import { appendAuditLog } from '../audit/audit-repository.ts';
import type { StudioDb, StudioTx } from '../db/studio-db-types.ts';
import type { LockedProjectWebhook } from '../db/webhook-lock.ts';
import { WEBHOOK_TEST_AUDIT_ACTION } from '../db/webhook-test-lock.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import type { WebhookPutBody } from './webhook-config-body.ts';
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
  type WebhookKeyEnv,
  WebhookSecretError,
} from './webhook-secret.ts';
import { sendWebhook, type WebhookRequest, type WebhookSendResult } from './webhook-send.ts';
import { signWebhookBody } from './webhook-sign.ts';
import { parseWebhookUrl } from './webhook-target.ts';

// S6 P8 (design section 5, Revision 1 R1.1 to R1.3): the project webhook's configuration, its secret rotation and
// the test send. Every write runs in one transaction under lockProject (the project lock first, the Outbox order
// of S6 P7), and every decision reads the ProjectWebhook row with lockProjectWebhook, never a plain read.
// Nothing here returns, audits or logs the URL, a secret, a cipher or a signature: the audit meta is
// `operation` and `projectId`. The test send takes no network call inside a transaction.

/** The previous secret signs and verifies for this long after a rotation (design R1.2, owner item 5). */
export const WEBHOOK_PREVIOUS_WINDOW_MS = 24 * 60 * 60 * 1000;
/** One test send per project per interval, counted from the audit rows of that project (under its lock). */
export const WEBHOOK_TEST_INTERVAL_MS = 10_000;

const UPDATE_ACTION = 'delivery.webhook.update';
const ROTATE_ACTION = 'delivery.webhook.rotate';
const TEST_ACTION = WEBHOOK_TEST_AUDIT_ACTION;
const TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

// Authorization is `delivery.manage` (owner only), decided by defineRoute on the route resource before any handler
// runs. This module imports no auth code (the delivery lint rule), so the actor is only the member id for audit.
export type WebhookActor = { memberId: string };

export type WebhookCtx = {
  db: StudioDb;
  actor: WebhookActor;
  requestId: string;
  clientIp: string | null;
  now?: () => Date;
  /** Key environment, read at call time. Defaults to process.env. */
  env?: WebhookKeyEnv;
  /** The sender. Defaults to sendWebhook; tests inject a fake transport through it. */
  send?: (request: WebhookRequest) => Promise<WebhookSendResult>;
};

/** What the owner may see of the configuration. The URL is included (owner only, no-store); no secret ever is. */
export type WebhookView = {
  url: string;
  enabled: boolean;
  previousSecretActive: boolean;
  previousExpiresAt: string | null;
};

export type WebhookPutResult = { webhook: WebhookView; secret?: string };

export type WebhookTestResult = { ok: true } | { ok: false; code: string };

type WebhookState = Pick<LockedProjectWebhook, 'url' | 'enabled' | 'previousSecretCipher' | 'previousExpiresAt'>;

type WebhookRowWrite = {
  url?: string;
  enabled?: boolean;
  secretCipher?: string;
  keyVer?: number;
  previousSecretCipher?: string | null;
  previousKeyVer?: number | null;
  previousExpiresAt?: Date | null;
};

function clock(ctx: WebhookCtx): Date {
  return ctx.now?.() ?? new Date();
}

/** A missing or unusable key (or a cipher that does not open) answers 503 with a fixed code and nothing else. */
function unavailableOnKeyError(error: unknown): never {
  if (error instanceof WebhookSecretError) {
    throw new StudioHandlerError({ code: 'UNAVAILABLE' });
  }
  throw error;
}

/** True while the previous secret is in its overlap window. The signer uses the same comparison. */
function previousWindowOpen(row: WebhookState, nowMs: number): boolean {
  return (
    row.previousSecretCipher !== null &&
    row.previousExpiresAt !== null &&
    row.previousExpiresAt.getTime() > nowMs
  );
}

function viewOf(state: WebhookState, nowMs: number): WebhookView {
  const open = previousWindowOpen(state, nowMs);
  return {
    url: state.url,
    enabled: state.enabled,
    previousSecretActive: open,
    previousExpiresAt: open && state.previousExpiresAt !== null ? state.previousExpiresAt.toISOString() : null,
  };
}

function sealNewSecret(secret: string, projectId: string, env: WebhookKeyEnv): { cipher: string; keyVer: number } {
  try {
    return encryptWebhookSecret(secret, projectId, env);
  } catch (error) {
    return unavailableOnKeyError(error);
  }
}

/** Opens the current secret. Only called when no previous window is open, so the previous cipher is never touched then. */
function openCurrentSecret(row: LockedProjectWebhook, projectId: string, env: WebhookKeyEnv): string {
  try {
    return decryptWebhookSecret(row.secretCipher, projectId, row.keyVer, env);
  } catch (error) {
    return unavailableOnKeyError(error);
  }
}

/** Opens the previous secret. Only called while its window is open, so an expired previous cipher is never decrypted. */
function openPreviousSecret(row: LockedProjectWebhook, projectId: string, env: WebhookKeyEnv): string {
  try {
    if (row.previousSecretCipher === null || row.previousKeyVer === null) {
      throw new WebhookSecretError('cipher_invalid');
    }
    return decryptWebhookSecret(row.previousSecretCipher, projectId, row.previousKeyVer, env);
  } catch (error) {
    return unavailableOnKeyError(error);
  }
}

/** GET: the configuration without any secret. Plain read, no write, no lock. */
export async function readWebhookConfig(
  ctx: WebhookCtx,
  key: string,
): Promise<{ webhook: WebhookView | null }> {
  const project = await ctx.db.project.findUnique({ where: { key }, select: { id: true } });
  if (project === null) throw new StudioHandlerError({ code: 'NOT_FOUND' });
  const row = await ctx.db.projectWebhook.findUnique({
    where: { projectId: project.id },
    select: { url: true, enabled: true, previousSecretCipher: true, previousExpiresAt: true },
  });
  if (row === null) return { webhook: null };
  return { webhook: viewOf(row, clock(ctx).getTime()) };
}

/**
 * PUT: create, change the URL or enabled flag, or rotate the secret (S6 P8).
 * - A first save needs a url; it creates the row and returns the new secret once.
 * - rotateSecret moves the current secret to previous with a 24 h window and returns the new secret once. A rotation
 *   while the window is open answers 409 `rotation_pending` unless dropPrevious is set; dropPrevious clears the previous
 *   secret at once (revoke now).
 * - A save with no change writes nothing and audits nothing.
 * The key is needed only to seal a new secret; a URL or enabled change works without it.
 */
export async function putWebhookConfig(
  ctx: WebhookCtx,
  key: string,
  body: WebhookPutBody,
): Promise<WebhookPutResult> {
  if (body.dropPrevious === true && body.rotateSecret !== true) {
    throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'invalid_body' });
  }
  if (body.url !== undefined && parseWebhookUrl(body.url) === null) {
    throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'invalid_body' });
  }
  const at = clock(ctx);
  const nowMs = at.getTime();
  const env = ctx.env ?? process.env;
  const rotate = body.rotateSecret === true;
  const dropPrevious = body.dropPrevious === true;

  return ctx.db.$transaction(async (tx: StudioTx) => {
    const locked = await tx.lockProject(key);
    if (locked === null) throw new StudioHandlerError({ code: 'NOT_FOUND' });
    const projectId = locked.project.id;
    const row = await tx.lockProjectWebhook(projectId);

    if (row === null) {
      if (body.url === undefined) {
        throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'invalid_body' });
      }
      const secret = generateWebhookSecret();
      const sealed = sealNewSecret(secret, projectId, env);
      const enabled = body.enabled ?? true;
      await tx.projectWebhook.create({
        data: {
          projectId,
          url: body.url,
          secretCipher: sealed.cipher,
          keyVer: sealed.keyVer,
          enabled,
        },
      });
      await writeWebhookAudit(tx, ctx, at, projectId, UPDATE_ACTION, 'create');
      return { webhook: { url: body.url, enabled, previousSecretActive: false, previousExpiresAt: null }, secret };
    }

    if (rotate && previousWindowOpen(row, nowMs) && !dropPrevious) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'rotation_pending' });
    }

    const write: WebhookRowWrite = {};
    if (body.url !== undefined && body.url !== row.url) write.url = body.url;
    if (body.enabled !== undefined && body.enabled !== row.enabled) write.enabled = body.enabled;
    let secret: string | undefined;
    if (rotate) {
      secret = generateWebhookSecret();
      const sealed = sealNewSecret(secret, projectId, env);
      write.secretCipher = sealed.cipher;
      write.keyVer = sealed.keyVer;
      if (dropPrevious) {
        write.previousSecretCipher = null;
        write.previousKeyVer = null;
        write.previousExpiresAt = null;
      } else {
        write.previousSecretCipher = row.secretCipher;
        write.previousKeyVer = row.keyVer;
        write.previousExpiresAt = new Date(nowMs + WEBHOOK_PREVIOUS_WINDOW_MS);
      }
    }

    const next: WebhookState = {
      url: write.url ?? row.url,
      enabled: write.enabled ?? row.enabled,
      previousSecretCipher: rotate ? write.previousSecretCipher ?? null : row.previousSecretCipher,
      previousExpiresAt: rotate ? write.previousExpiresAt ?? null : row.previousExpiresAt,
    };
    if (Object.keys(write).length === 0) {
      return { webhook: viewOf(next, nowMs) };
    }

    // The row is held FOR UPDATE, so this CAS cannot miss; a count other than one is refused, not retried.
    const updated = await tx.projectWebhook.updateMany({
      where: { projectId, secretCipher: row.secretCipher, keyVer: row.keyVer },
      data: write,
    });
    if (updated.count !== 1) throw new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });

    const operation = rotate ? (dropPrevious ? 'rotate_drop_previous' : 'rotate') : 'update';
    await writeWebhookAudit(tx, ctx, at, projectId, rotate ? ROTATE_ACTION : UPDATE_ACTION, operation);
    return secret === undefined ? { webhook: viewOf(next, nowMs) } : { webhook: viewOf(next, nowMs), secret };
  }, TX_OPTIONS);
}

/**
 * POST .../webhook/test: one signed `ping` to the stored URL, answered with a fixed code only (S6 P8, design section 5).
 * Limited to one per project per 10 s. The limit and the audit row that records the attempt are decided under the project
 * lock, in the same transaction that reads the webhook row and signs the body. The send itself runs after the commit,
 * so no network call holds a lock. The ping is signed with the secret the signer would use at that moment.
 */
export async function testWebhook(ctx: WebhookCtx, key: string): Promise<WebhookTestResult> {
  const at = clock(ctx);
  const nowMs = at.getTime();
  const env = ctx.env ?? process.env;
  const send = ctx.send ?? sendWebhook;

  const prepared = await ctx.db.$transaction(async (tx: StudioTx) => {
    const locked = await tx.lockProject(key);
    if (locked === null) throw new StudioHandlerError({ code: 'NOT_FOUND' });
    const projectId = locked.project.id;
    // A locking read (review P2 of dd184e5): a plain read would see the start snapshot and miss a send that committed
    // while this call waited on the project lock. The window is strict: an attempt exactly WEBHOOK_TEST_INTERVAL_MS
    // ago does not count.
    const recent = await tx.countRecentWebhookTestsForUpdate(
      projectId,
      new Date(nowMs - WEBHOOK_TEST_INTERVAL_MS),
    );
    if (recent > 0) throw new StudioHandlerError({ code: 'RATE_LIMITED' });

    const row = await tx.lockProjectWebhook(projectId);
    if (row === null) throw new StudioHandlerError({ code: 'NOT_FOUND' });
    const secret = previousWindowOpen(row, nowMs)
      ? openPreviousSecret(row, projectId, env)
      : openCurrentSecret(row, projectId, env);
    const body = JSON.stringify({ event: 'ping', project: key, channel: null, releaseSeq: null, channelRevision: null });
    const signature = signWebhookBody(body, { secret }, nowMs);
    await writeWebhookAudit(tx, ctx, at, projectId, TEST_ACTION, 'test');
    return { url: row.url, body, signature };
  }, TX_OPTIONS);

  const result = await send({ url: prepared.url, body: prepared.body, signature: prepared.signature });
  return result.ok ? { ok: true } : { ok: false, code: result.code };
}

async function writeWebhookAudit(
  tx: StudioTx,
  ctx: WebhookCtx,
  at: Date,
  projectId: string,
  action: string,
  operation: string,
): Promise<void> {
  await appendAuditLog(tx, {
    action,
    outcome: 'ok',
    actorId: ctx.actor.memberId,
    targetType: 'project',
    targetId: projectId,
    projectId,
    requestId: ctx.requestId,
    clientIp: ctx.clientIp,
    meta: { operation, projectId },
    at,
  });
}
