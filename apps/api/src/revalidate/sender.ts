import { randomUUID } from 'node:crypto';

import type { Database } from '../database.js';
import { type RevalidateDelivery, RevalidateDeliveryState } from '../generated/prisma/client.js';
import { buildRevalidateBody } from './body.js';
import { type RevalidateSenderConfig, validateRevalidatePageKey, validateRevalidateVersion } from './config.js';
import { SIGNATURE_HEADER, signRevalidateBody } from './sign.js';

export const REVALIDATE_TIMESTAMP_WINDOW_SEC = 300;
export const REVALIDATE_MAX_ATTEMPTS = 10;
export const REVALIDATE_LEASE_MS = 30_000;
export const REVALIDATE_REQUEST_TIMEOUT_MS = 5_000;
export const REVALIDATE_POLL_MS = 1_000;
export const REVALIDATE_LAST_STATUS_UNPUBLISHED = -1;
export const LOG_REVALIDATE_DEAD = 'cms_revalidate_delivery_dead';
export const LOG_REVALIDATE_SEND_FAILED = 'cms_revalidate_delivery_send_failed';

export type RevalidateClock = () => number;

export type RevalidateFetch = typeof fetch;

function pageKeyUpper(key: string): string {
  return key.toUpperCase();
}

function jitteredBackoffMs(attempt: number): number {
  const base = Math.min(60_000, 1_000 * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.floor(Math.random() * 250);
  return base + jitter;
}

function isRetryableStatus(status: number): boolean {
  return status === 409 || status === 429 || status >= 500 || (status >= 300 && status < 400);
}

function claimWhere(now: Date) {
  return {
    nextAttemptAt: { lte: now },
    OR: [
      {
        state: { in: [RevalidateDeliveryState.pending, RevalidateDeliveryState.failed] },
        OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
      },
      { state: RevalidateDeliveryState.in_progress, leaseUntil: { lt: now } },
    ],
  };
}

export async function reconcileDeliveryPayload(
  database: Pick<Database, 'page'>,
  row: Pick<RevalidateDelivery, 'pageKey' | 'version' | 'signedAt' | 'deliveryId'>,
  nowUnix: number,
): Promise<
  | { action: 'send'; deliveryId: string; version: number; signedAt: number }
  | { action: 'complete_unpublished' }
> {
  const page = await database.page.findUnique({
    where: { key: pageKeyUpper(row.pageKey) },
    include: { publishedVersion: true },
  });
  if (!page?.publishedVersion) return { action: 'complete_unpublished' };
  const currentVersion = page.publishedVersion.version;
  validateRevalidateVersion(currentVersion);
  if (currentVersion !== row.version) {
    return { action: 'send', deliveryId: randomUUID(), version: currentVersion, signedAt: nowUnix };
  }
  const withinWindow = nowUnix - row.signedAt <= REVALIDATE_TIMESTAMP_WINDOW_SEC;
  if (withinWindow) {
    return { action: 'send', deliveryId: row.deliveryId, version: row.version, signedAt: row.signedAt };
  }
  return { action: 'send', deliveryId: randomUUID(), version: row.version, signedAt: nowUnix };
}

export async function claimNextDelivery(database: Database, now: Date): Promise<RevalidateDelivery | null> {
  const due = claimWhere(now);
  const candidate = await database.revalidateDelivery.findFirst({
    where: due,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (!candidate) return null;
  const leaseUntil = new Date(now.getTime() + REVALIDATE_LEASE_MS);
  const reclaimed = candidate.state === 'in_progress';
  const attempts = reclaimed ? candidate.attempts + 1 : candidate.attempts;
  if (reclaimed && attempts >= REVALIDATE_MAX_ATTEMPTS) {
    const dead = await database.revalidateDelivery.updateMany({
      where: { id: candidate.id, state: 'in_progress', leaseUntil: { lt: now }, nextAttemptAt: { lte: now } },
      data: { state: 'dead', leaseUntil: null, attempts },
    });
    if (dead.count === 1) {
      console.error(LOG_REVALIDATE_DEAD, {
        pageKey: candidate.pageKey,
        deliveryId: candidate.deliveryId,
        attempts,
        lastStatus: candidate.lastStatus,
      });
    }
    return null;
  }
  const claimed = await database.revalidateDelivery.updateMany({
    where: { id: candidate.id, ...due },
    data: { state: 'in_progress', leaseUntil, ...(reclaimed ? { attempts } : {}) },
  });
  if (claimed.count !== 1) return null;
  return database.revalidateDelivery.findUnique({ where: { id: candidate.id } });
}

export async function deliverRevalidateRow(
  database: Database,
  config: RevalidateSenderConfig,
  row: RevalidateDelivery,
  deps: { now: RevalidateClock; fetchImpl: RevalidateFetch },
): Promise<void> {
  const nowUnix = deps.now();
  validateRevalidatePageKey(row.pageKey);
  validateRevalidateVersion(row.version);

  const reconciled = await reconcileDeliveryPayload(database, row, nowUnix);
  if (reconciled.action === 'complete_unpublished') {
    await database.revalidateDelivery.update({
      where: { id: row.id },
      data: {
        state: 'completed',
        leaseUntil: null,
        lastStatus: REVALIDATE_LAST_STATUS_UNPUBLISHED,
      },
    });
    return;
  }

  const { deliveryId, version, signedAt } = reconciled;

  if (deliveryId !== row.deliveryId || version !== row.version || signedAt !== row.signedAt) {
    await database.revalidateDelivery.update({
      where: { id: row.id },
      data: { deliveryId, version, signedAt, state: 'in_progress' },
    });
  }

  const bodyUtf8 = buildRevalidateBody({
    key: row.pageKey,
    version,
    timestamp: signedAt,
    deliveryId,
  });
  const signature = signRevalidateBody(config.secret, bodyUtf8);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REVALIDATE_REQUEST_TIMEOUT_MS);
  let status = 0;
  try {
    const response = await deps.fetchImpl(config.targetUrl, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'content-type': 'application/json',
        [SIGNATURE_HEADER]: signature,
      },
      body: bodyUtf8,
      signal: controller.signal,
    });
    status = response.status;
    await response.body?.cancel();
  } catch {
    // status remains 0 for network failures
  } finally {
    clearTimeout(timeout);
  }

  if (status >= 200 && status < 300) {
    await database.revalidateDelivery.update({
      where: { id: row.id },
      data: { state: 'completed', leaseUntil: null, lastStatus: status, attempts: row.attempts },
    });
    return;
  }

  if (!isRetryableStatus(status) && status !== 0) {
    await markDead(database, row.id, row.pageKey, deliveryId, row.attempts + 1, status);
    return;
  }

  const attempts = row.attempts + 1;
  if (attempts >= REVALIDATE_MAX_ATTEMPTS) {
    await markDead(database, row.id, row.pageKey, deliveryId, attempts, status);
    return;
  }

  const nextAttemptAt = new Date(deps.now() * 1000 + jitteredBackoffMs(attempts));
  console.error(LOG_REVALIDATE_SEND_FAILED, { pageKey: row.pageKey, status, attempts });
  await database.revalidateDelivery.update({
    where: { id: row.id },
    data: {
      state: 'failed',
      attempts,
      nextAttemptAt,
      leaseUntil: null,
      lastStatus: status === 0 ? null : status,
    },
  });
}

async function markDead(
  database: Database,
  id: string,
  pageKey: string,
  deliveryId: string,
  attempts: number,
  lastStatus: number | null,
): Promise<void> {
  console.error(LOG_REVALIDATE_DEAD, { pageKey, deliveryId, attempts, lastStatus });
  await database.revalidateDelivery.update({
    where: { id },
    data: { state: 'dead', leaseUntil: null, attempts, lastStatus },
  });
}

export async function runRevalidateSenderTick(
  database: Database,
  config: RevalidateSenderConfig,
  deps: { now: RevalidateClock; fetchImpl: RevalidateFetch },
): Promise<void> {
  const now = new Date(deps.now() * 1000);
  const row = await claimNextDelivery(database, now);
  if (!row) return;
  try {
    await deliverRevalidateRow(database, config, row, deps);
  } catch {
    const attempts = row.attempts + 1;
    if (attempts >= REVALIDATE_MAX_ATTEMPTS) {
      await markDead(database, row.id, row.pageKey, row.deliveryId, attempts, null);
      return;
    }
    await database.revalidateDelivery.update({
      where: { id: row.id },
      data: {
        state: 'failed',
        leaseUntil: null,
        attempts,
        nextAttemptAt: new Date(deps.now() * 1000 + jitteredBackoffMs(attempts)),
      },
    });
  }
}