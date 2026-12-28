import { randomUUID } from 'node:crypto';

import {
  getOutboxDrainDb,
  type OutboxDrainDb,
  type OutboxFinish,
  type OutboxRow,
  type OutboxSendDecision,
  type StudioDb,
} from '../db/index.ts';
import { type StructuredLogInput, writeStructuredLog } from '../structured-log.ts';
import {
  isAttemptsExhausted,
  OUTBOX_BATCH,
  OUTBOX_DRAIN_INTERVAL_MS,
  OUTBOX_RELEASE_DELAY_SECONDS,
  retryDelaySeconds,
} from './outbox-policy.ts';
import { decryptWebhookSecret, type WebhookKeyEnv, WebhookSecretError } from './webhook-secret.ts';
import { sendWebhook, type WebhookRequest, type WebhookSendResult } from './webhook-send.ts';
import { signWebhookBody } from './webhook-sign.ts';

// S6 P9 (design section 6, Revision 1 R1.2 item 5): the Outbox drain. One pass claims up to OUTBOX_BATCH due rows
// and sends each one. No cron is needed: the routes that change a pointer, the owner's list, housekeeping and
// delivery reads call it after the response (see scheduleOutboxDrain and the throttle below).
//
// For each claimed row, in order:
//   1. readSendTarget: one locking transaction (project, channel, webhook). Stale ends the row as `stale`, no send.
//   2. The secret is decrypted outside the transaction: the previous secret only while its window is open (the
//      database chose it), the current one otherwise. A missing or invalid key gives the attempt back (`release`,
//      code key_unavailable), so the row stays pending and nothing is burned. Any other decrypt failure counts.
//   3. The body is built from the row and the locked values (no release data). It is signed and sent with the
//      signer's header only (the sender adds the rest). No transaction is open during the network call.
//   4. The row is finished under its claim token. A finish that changes nothing belongs to a lost claim: discarded.
//
// Nothing here stores or logs a URL, secret, signature, cipher or response body. lastError is a fixed code.

export type OutboxSend = (request: WebhookRequest) => Promise<WebhookSendResult>;

export type OutboxDrainDeps = {
  drainDb: OutboxDrainDb;
  /** Key environment, read when a secret is opened. */
  env: WebhookKeyEnv;
  /** The sender. Defaults to sendWebhook; tests inject a fake through it. */
  send?: OutboxSend;
  /** Clock for the signature timestamp only. Every Outbox time is the database clock. */
  now?: () => Date;
  newClaimToken?: () => string;
  batch?: number;
  log?: (input: StructuredLogInput) => void;
};

export type OutboxDrainReport = {
  candidates: number;
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
  stale: number;
  deferred: number;
};

type Claim = { row: OutboxRow; token: string; attempts: number };
type Outcome = keyof Omit<OutboxDrainReport, 'candidates' | 'claimed'>;

/** One drain pass. Throws only when the database cannot be read at all; a row that fails is recorded, not thrown. */
export async function runOutboxDrain(deps: OutboxDrainDeps): Promise<OutboxDrainReport> {
  const report: OutboxDrainReport = { candidates: 0, claimed: 0, sent: 0, retried: 0, failed: 0, stale: 0, deferred: 0 };
  await deps.drainDb.failExhaustedLeases();
  const rows = await deps.drainDb.findCandidates(deps.batch ?? OUTBOX_BATCH);
  report.candidates = rows.length;

  const claims: Claim[] = [];
  for (const row of rows) {
    const token = (deps.newClaimToken ?? randomUUID)();
    const attempts = await deps.drainDb.claim(row.id, token);
    if (attempts !== null) claims.push({ row, token, attempts });
  }
  report.claimed = claims.length;

  const outcomes = await Promise.allSettled(claims.map((claim) => processClaim(deps, claim)));
  for (const outcome of outcomes) {
    if (outcome.status === 'fulfilled') report[outcome.value] += 1;
  }
  return report;
}

async function processClaim(deps: OutboxDrainDeps, claim: Claim): Promise<Outcome> {
  const { drainDb } = deps;

  let decision: OutboxSendDecision;
  try {
    decision = await drainDb.readSendTarget(claim.row);
  } catch {
    await finishQuietly(deps, claim, { kind: 'release', delaySeconds: OUTBOX_RELEASE_DELAY_SECONDS, code: 'read_failed' });
    return 'deferred';
  }
  if (decision.kind === 'stale') {
    await finishQuietly(deps, claim, { kind: 'stale' });
    return 'stale';
  }

  let secret: string;
  try {
    secret = decryptWebhookSecret(decision.cipher, decision.projectId, decision.keyVer, deps.env);
  } catch (error) {
    if (isKeyUnavailable(error)) {
      await finishQuietly(deps, claim, {
        kind: 'release',
        delaySeconds: OUTBOX_RELEASE_DELAY_SECONDS,
        code: 'key_unavailable',
      });
      return 'deferred';
    }
    return failAttempt(deps, claim, 'secret_unavailable');
  }

  const body = JSON.stringify({
    event: decision.event,
    project: decision.projectKey,
    channel: decision.channelName,
    releaseSeq: decision.releaseSeq,
    channelRevision: decision.channelRevision,
  });
  const send: OutboxSend = deps.send ?? sendWebhook;
  let outcome: { ok: true } | { ok: false; code: string };
  try {
    const signature = signWebhookBody(body, { secret }, (deps.now ?? (() => new Date()))().getTime());
    const result = await send({ url: decision.url, body, signature });
    outcome = result.ok ? { ok: true } : { ok: false, code: result.code };
  } catch {
    outcome = { ok: false, code: 'internal' };
  }

  if (outcome.ok) {
    await finishQuietly(deps, claim, { kind: 'sent' });
    return 'sent';
  }
  return failAttempt(deps, claim, outcome.code);
}

/** The attempt used by this claim failed: the eighth failure makes the row `failed`, the others wait for the backoff. */
async function failAttempt(deps: OutboxDrainDeps, claim: Claim, code: string): Promise<Outcome> {
  if (isAttemptsExhausted(claim.attempts)) {
    await finishQuietly(deps, claim, { kind: 'failed', code });
    return 'failed';
  }
  await finishQuietly(deps, claim, { kind: 'retry', delaySeconds: retryDelaySeconds(claim.attempts), code });
  return 'retried';
}

function isKeyUnavailable(error: unknown): boolean {
  return error instanceof WebhookSecretError && (error.code === 'key_missing' || error.code === 'key_invalid');
}

/**
 * A finish that fails leaves the row to its lease, which expires after 60 s; the next drain sees the row again. The
 * log line carries the event and a code only.
 */
async function finishQuietly(deps: OutboxDrainDeps, claim: Claim, finish: OutboxFinish): Promise<void> {
  try {
    await deps.drainDb.finish(claim.row.id, claim.token, finish);
  } catch {
    (deps.log ?? writeStructuredLog)({ level: 'warn', event: 'outbox.finish', code: 'write_failed' });
  }
}

/** Lets one call through per interval, in memory for this instance. The first call passes. */
export type DrainThrottle = { take: (nowMs: number) => boolean };

export function createDrainThrottle(intervalMs: number): DrainThrottle {
  let last: number | null = null;
  return {
    take(nowMs: number): boolean {
      if (last !== null && nowMs >= last && nowMs - last < intervalMs) return false;
      last = nowMs;
      return true;
    },
  };
}

/**
 * Read-triggered drains (delivery requests that authenticate, and the owner's Outbox list) share one gate: at most one
 * drain per OUTBOX_DRAIN_INTERVAL_MS per instance. A normal delivery read therefore does no write unless a row is due.
 */
export const readTriggeredDrainThrottle: DrainThrottle = createDrainThrottle(OUTBOX_DRAIN_INTERVAL_MS);

/**
 * One drain for a studio handle. It never throws: a failed run is logged as a code and its rows wait for the next
 * trigger. Returns null when the run did not complete.
 */
export async function drainOutboxForStudio(
  studio: StudioDb,
  env: WebhookKeyEnv = process.env,
): Promise<OutboxDrainReport | null> {
  try {
    return await runOutboxDrain({ drainDb: getOutboxDrainDb(studio), env });
  } catch {
    writeStructuredLog({ level: 'warn', event: 'outbox.drain', code: 'run_failed' });
    return null;
  }
}

/**
 * Next's after(), or a stand-in: runs a task once the response is sent. The routes pass delivery/after-response.ts, which
 * resolves to nothing outside a Next request. A scheduler that refuses is not an error for the caller.
 */
export type AfterSchedule = (task: () => Promise<void>) => Promise<void> | void;

/**
 * Schedules one drain after the response. A scheduler that refuses (no request scope) runs nothing now; the rows wait
 * for the next trigger. Never rejects, so a route's answer is never changed by the drain.
 */
export async function scheduleOutboxDrain(studio: StudioDb, schedule: AfterSchedule): Promise<void> {
  try {
    await schedule(async () => {
      await drainOutboxForStudio(studio);
    });
  } catch {
    // No request scope: nothing is scheduled. The next pointer change, read or housekeeping run drains the rows.
  }
}

/** Schedules a drain only when the shared read gate lets this call through. */
export async function scheduleReadTriggeredDrain(studio: StudioDb, schedule: AfterSchedule, nowMs: number): Promise<void> {
  if (!readTriggeredDrainThrottle.take(nowMs)) return;
  await scheduleOutboxDrain(studio, schedule);
}
