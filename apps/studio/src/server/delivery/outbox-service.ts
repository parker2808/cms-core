import { appendAuditLog } from '../audit/audit-repository.ts';
import type { StudioDb, StudioTx } from '../db/studio-db-types.ts';
import { StudioHandlerError } from '../projects/service-error.ts';

// S6 P9 (design section 6): the owner's Outbox list and the per-channel resync. Owner only (`delivery.manage`, decided
// by defineRoute before these run). Nothing returned or audited carries a URL, secret, signature or response: a row's
// lastError is a fixed code, and the audit meta is `operation` and `projectId`.

export const OUTBOX_PAGE_SIZE = 20;
export const RESYNC_AUDIT_ACTION = 'delivery.resync';

const TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

export type OutboxCtx = {
  db: StudioDb;
  actor: { memberId: string };
  requestId: string;
  clientIp: string | null;
  now?: () => Date;
};

export type OutboxRowView = {
  id: string;
  channelName: string;
  releaseId: string;
  channelRevision: number;
  event: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  nextAttemptAt: string;
  sentAt: string | null;
};

export type OutboxPage = { items: OutboxRowView[]; nextCursor: string | null };

export type ResyncResult = { channelName: string; channelRevision: number; queued: number };

type Position = { createdAt: Date; id: string };

function invalidCursor(): StudioHandlerError {
  return new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'invalid_body' });
}

/** The position after a row: its created time and id, as an opaque base64url token. */
function encodeCursor(row: Position): string {
  return Buffer.from(JSON.stringify({ t: row.createdAt.getTime(), i: row.id }), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): Position {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalidCursor();
  const { t, i } = parsed as { t?: unknown; i?: unknown };
  if (!Number.isInteger(t) || typeof i !== 'string' || i.length < 1 || i.length > 36) throw invalidCursor();
  // A time outside JavaScript's Date range (for example 1e20) is not a position; Prisma would fail on it with a 500.
  const createdAt = new Date(t as number);
  if (Number.isNaN(createdAt.getTime())) throw invalidCursor();
  return { createdAt, id: i };
}

/** Newest first, 20 per page. The page after `cursor` is strictly older by (createdAt, id). */
export async function listOutbox(ctx: OutboxCtx, key: string, cursor: string | null): Promise<OutboxPage> {
  const project = await ctx.db.project.findUnique({ where: { key }, select: { id: true } });
  if (project === null) throw new StudioHandlerError({ code: 'NOT_FOUND' });
  const position = cursor === null ? null : decodeCursor(cursor);
  const rows = await ctx.db.outbox.findMany({
    where: {
      projectId: project.id,
      ...(position === null
        ? {}
        : {
            OR: [
              { createdAt: { lt: position.createdAt } },
              { createdAt: position.createdAt, id: { lt: position.id } },
            ],
          }),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: OUTBOX_PAGE_SIZE + 1,
    select: {
      id: true,
      channelName: true,
      releaseId: true,
      channelRevision: true,
      event: true,
      status: true,
      attempts: true,
      lastError: true,
      createdAt: true,
      nextAttemptAt: true,
      sentAt: true,
    },
  });
  const shown = rows.slice(0, OUTBOX_PAGE_SIZE);
  const last = shown[shown.length - 1];
  return {
    items: shown.map((row) => ({
      id: row.id,
      channelName: row.channelName,
      releaseId: row.releaseId,
      channelRevision: row.channelRevision,
      event: row.event,
      status: row.status,
      attempts: row.attempts,
      lastError: row.lastError,
      createdAt: row.createdAt.toISOString(),
      nextAttemptAt: row.nextAttemptAt.toISOString(),
      sentAt: row.sentAt === null ? null : row.sentAt.toISOString(),
    })),
    nextCursor: rows.length > OUTBOX_PAGE_SIZE && last !== undefined ? encodeCursor(last) : null,
  };
}

/**
 * Queues one fresh `channel.moved` row for the channel's current pointer, under the project lock (the enqueue's own
 * locking reads then pick the webhook). Refused for an archived project, a channel with no release, a missing
 * channel, or a project whose webhook is not enabled (nothing would be queued). The caller schedules the drain.
 */
export async function resyncChannel(ctx: OutboxCtx, key: string, channelName: string): Promise<ResyncResult> {
  const at = ctx.now?.() ?? new Date();
  return ctx.db.$transaction(async (tx: StudioTx) => {
    const locked = await tx.lockProject(key);
    if (locked === null) throw new StudioHandlerError({ code: 'NOT_FOUND' });
    if (locked.project.status === 'archived') {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'project_archived' });
    }
    const row = locked.channels.find((channel) => channel.name === channelName);
    if (row === undefined) throw new StudioHandlerError({ code: 'NOT_FOUND' });
    if (row.releaseId === null) throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'no_release' });

    const queued = await tx.enqueueOutbox({
      event: 'channel.moved',
      projectId: locked.project.id,
      channelName: row.name,
    });
    if (queued === 0) throw new StudioHandlerError({ code: 'CONFLICT', reason: 'webhook_not_enabled' });

    await appendAuditLog(tx, {
      action: RESYNC_AUDIT_ACTION,
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'project',
      targetId: locked.project.id,
      projectId: locked.project.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta: { operation: 'resync', projectId: locked.project.id },
      at,
    });
    return { channelName: row.name, channelRevision: row.revision, queued };
  }, TX_OPTIONS);
}
