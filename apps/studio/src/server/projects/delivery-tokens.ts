import { appendAuditLog } from '../audit/audit-repository.ts';
import { type AuthenticatedActor, can } from '../auth/policy.ts';
import type { StudioDb, StudioTx } from '../db/studio-db-types.ts';
import type { DeliveryTokenCreateBody } from '../delivery/token-body.ts';
import {
  type DeliveryRandomSource,
  deliveryTokenPrefix,
  generateDeliveryToken,
  hashDeliveryToken,
} from '../delivery/token-format.ts';
import { StudioHandlerError } from './service-error.ts';

// S6 P5 (design section 3, Revision 1 R1.2 item 4): the delivery read-token service behind the three management
// routes. Owner only (`delivery.manage`). A token is returned once, by create, and is never stored, logged or
// audited: only its prefix and sha256 are written, and every view is built field by field so no hash reaches a
// response. Create counts the active tokens under the project lock with locking reads, so the cap of 10 holds
// with concurrent creators. Revoke sets revokedAt once; a second revoke answers the same without a write.
// Archived projects may create and revoke (design section 3).

export const DELIVERY_TOKEN_ACTIVE_LIMIT = 10;
/** A prefix collision (P2002) is retried with a new token in a new transaction; more than this is a failure. */
const CREATE_ATTEMPTS = 3;
const TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

export type DeliveryTokenCtx = {
  db: StudioDb;
  actor: AuthenticatedActor;
  requestId: string;
  clientIp: string | null;
  now?: () => Date;
  /** Test seam for the token bytes. Production uses the default CSPRNG. */
  random?: DeliveryRandomSource;
};

/** One token as the management screens read it: never the hash, never the whole token. */
export type DeliveryTokenView = {
  id: string;
  label: string;
  prefix: string;
  channelName: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  lastPackage: string | null;
  revokedAt: Date | null;
};

/** The create answer: the view plus the whole token, which exists only in this response. */
export type CreatedDeliveryToken = DeliveryTokenView & { token: string };

const VIEW_SELECT = {
  id: true,
  label: true,
  prefix: true,
  channelName: true,
  createdAt: true,
  lastUsedAt: true,
  lastPackage: true,
  revokedAt: true,
} as const;

type ViewRow = {
  id: string;
  label: string;
  prefix: string;
  channelName: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  lastPackage: string | null;
  revokedAt: Date | null;
};

/** Explicit field copy: a row never spreads into a response, so a stored hash cannot leak through a new column. */
function toView(row: ViewRow): DeliveryTokenView {
  return {
    id: row.id,
    label: row.label,
    prefix: row.prefix,
    channelName: row.channelName,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    lastPackage: row.lastPackage,
    revokedAt: row.revokedAt,
  };
}

/** Owner-only gate. Runs before any read, lock or write, so a denied caller reads and writes nothing. */
function requireDeliveryManage(ctx: DeliveryTokenCtx): void {
  if (!can(ctx.actor, 'delivery.manage', { scope: 'project' })) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
}

function clock(ctx: DeliveryTokenCtx): Date {
  return ctx.now?.() ?? new Date();
}

function isUniqueConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

/** The project's tokens, newest first, active and revoked. Plain read; no lock, no write. */
export async function listDeliveryTokens(
  ctx: DeliveryTokenCtx,
  key: string,
): Promise<{ tokens: DeliveryTokenView[] }> {
  requireDeliveryManage(ctx);
  const project = await ctx.db.project.findUnique({ where: { key }, select: { id: true } });
  if (project === null) {
    throw new StudioHandlerError({ code: 'NOT_FOUND' });
  }
  const rows = await ctx.db.deliveryToken.findMany({
    where: { projectId: project.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: VIEW_SELECT,
  });
  return { tokens: rows.map(toView) };
}

/**
 * Creates one read token for a project (S6 P5). The project lock is taken first (channels included), so the channel
 * name is checked against locked rows and the active count is read FOR UPDATE under that lock. The token is generated
 * outside the transaction and only its prefix and hash are written. The audit row carries the operation and the
 * project id and nothing else from the request. One transaction; any throw rolls back the token row too.
 */
export async function createDeliveryToken(
  ctx: DeliveryTokenCtx,
  key: string,
  body: DeliveryTokenCreateBody,
): Promise<CreatedDeliveryToken> {
  requireDeliveryManage(ctx);
  const channelName = body.channelName ?? null;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await createOnce(ctx, key, body.label, channelName);
    } catch (error) {
      // A prefix collision (P2002) rolls the whole transaction back: nothing was written, so a new token is safe.
      if (isUniqueConflict(error) && attempt < CREATE_ATTEMPTS) continue;
      throw error;
    }
  }
}

async function createOnce(
  ctx: DeliveryTokenCtx,
  key: string,
  label: string,
  channelName: string | null,
): Promise<CreatedDeliveryToken> {
  const at = clock(ctx);
  const token = generateDeliveryToken(ctx.random);
  const prefix = deliveryTokenPrefix(token);
  const hash = hashDeliveryToken(token);

  return ctx.db.$transaction(async (tx: StudioTx) => {
    const locked = await tx.lockProject(key);
    if (locked === null) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    if (channelName !== null && !locked.channels.some((channel) => channel.name === channelName)) {
      throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'channel_not_found' });
    }
    const active = await tx.countActiveDeliveryTokensForUpdate(locked.project.id);
    if (active >= DELIVERY_TOKEN_ACTIVE_LIMIT) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'limit_reached' });
    }

    const row = await tx.deliveryToken.create({
      data: {
        projectId: locked.project.id,
        prefix,
        hash,
        label,
        channelName,
        createdById: ctx.actor.memberId,
      },
      select: VIEW_SELECT,
    });

    await appendAuditLog(tx, {
      action: 'delivery.token.create',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'deliveryToken',
      targetId: row.id,
      projectId: locked.project.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta: { operation: 'create', projectId: locked.project.id },
      at,
    });

    return { ...toView(row), token };
  }, TX_OPTIONS);
}

/**
 * Revokes one token of one project (S6 P5). The project lock is taken first, then the token row is read FOR UPDATE
 * by id and project (Revision 1 R1.2 item 4, review of e972067). The decision comes from that locked row, not from a
 * snapshot: null is 404 (not in this project, the same answer as an unknown id); a row already revoked answers 200
 * with the stored time, no write and no audit row, so two concurrent revokes write one audit row and one time. Only
 * an unrevoked locked row is updated, by the pinned update, and audited. Revocation reaches the delivery endpoint
 * within its 60 s cache.
 */
export async function revokeDeliveryToken(
  ctx: DeliveryTokenCtx,
  key: string,
  tokenId: string,
): Promise<{ id: string; revokedAt: Date }> {
  requireDeliveryManage(ctx);
  const at = clock(ctx);

  return ctx.db.$transaction(async (tx: StudioTx) => {
    const locked = await tx.lockProject(key);
    if (locked === null) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    const token = await tx.lockDeliveryToken(locked.project.id, tokenId);
    if (token === null) {
      throw new StudioHandlerError({ code: 'NOT_FOUND' });
    }
    if (token.revokedAt !== null) {
      return { id: tokenId, revokedAt: token.revokedAt };
    }

    // The row is locked and unrevoked, so this update matches it; anything else means the lock did not hold.
    const { count } = await tx.deliveryToken.updateMany({
      where: { id: tokenId, projectId: locked.project.id, revokedAt: null },
      data: { revokedAt: at },
    });
    if (count !== 1) {
      throw new Error('delivery token revoke lost its locked row');
    }
    await appendAuditLog(tx, {
      action: 'delivery.token.revoke',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'deliveryToken',
      targetId: tokenId,
      projectId: locked.project.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta: { operation: 'revoke', projectId: locked.project.id },
      at,
    });
    return { id: tokenId, revokedAt: at };
  }, TX_OPTIONS);
}
