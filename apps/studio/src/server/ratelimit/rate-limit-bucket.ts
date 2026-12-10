import type { PrismaClient } from '../../generated/prisma/client.ts';

/** Proposed constants (measure and tune in ops, P2-T15). */
export const RATE_LIMIT_FAILURE_THRESHOLD = 5;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const RATE_LIMIT_DELETE_BATCH_MAX = 500;

export type RateLimitDb = Pick<PrismaClient, 'rateLimitBucket'>;

type MemoryWindow = {
  failures: number;
  windowStartMs: number;
};

const memoryByKey = new Map<string, MemoryWindow>();

function windowStartFor(now: Date): Date {
  const startMs = Math.floor(now.getTime() / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS;
  return new Date(startMs);
}

function recordMemoryFailure(key: string, now: Date): number {
  const ws = windowStartFor(now).getTime();
  const existing = memoryByKey.get(key);
  if (!existing || existing.windowStartMs !== ws) {
    memoryByKey.set(key, { failures: 1, windowStartMs: ws });
    return 1;
  }
  existing.failures += 1;
  return existing.failures;
}

function memoryFailures(key: string, now: Date): number {
  const ws = windowStartFor(now).getTime();
  const existing = memoryByKey.get(key);
  if (!existing || existing.windowStartMs !== ws) return 0;
  return existing.failures;
}

/**
 * Record an auth failure for an HMAC IP key (never a raw IP, P2-R58).
 * DB writes happen only after the in-memory threshold per instance (P2-T15).
 */
export async function recordRateLimitFailure(
  db: RateLimitDb,
  key: string,
  now: Date = new Date(),
): Promise<void> {
  if (!key || key.length > 120) {
    throw new Error('rate limit key invalid');
  }
  const failures = recordMemoryFailure(key, now);
  if (failures < RATE_LIMIT_FAILURE_THRESHOLD) {
    return;
  }

  const windowStart = windowStartFor(now);
  await db.rateLimitBucket.upsert({
    where: { key },
    create: { key, windowStart, count: failures },
    update: { count: { increment: 1 }, windowStart },
  });
}

/**
 * Fail-closed for auth failure paths when DB errors (documented at call sites in S2f2).
 */
export async function isRateLimited(
  db: RateLimitDb,
  key: string,
  now: Date = new Date(),
): Promise<boolean> {
  const inMemory = memoryFailures(key, now);
  if (inMemory >= RATE_LIMIT_FAILURE_THRESHOLD) {
    return true;
  }

  const row = await db.rateLimitBucket.findUnique({ where: { key } });
  if (!row) return false;
  const age = now.getTime() - row.windowStart.getTime();
  if (age >= RATE_LIMIT_WINDOW_MS) {
    return false;
  }
  const effective = Math.max(row.count, inMemory);
  return effective >= RATE_LIMIT_FAILURE_THRESHOLD;
}

export async function deleteStaleRateLimitBuckets(
  db: RateLimitDb,
  now: Date = new Date(),
  batchSize: number = RATE_LIMIT_DELETE_BATCH_MAX,
): Promise<number> {
  const bounded = Math.max(1, Math.min(batchSize, RATE_LIMIT_DELETE_BATCH_MAX));
  const cutoff = new Date(now.getTime() - RATE_LIMIT_WINDOW_MS);
  const rows = await db.rateLimitBucket.findMany({
    where: { windowStart: { lt: cutoff } },
    select: { key: true },
    take: bounded,
    orderBy: { windowStart: 'asc' },
  });
  if (rows.length === 0) return 0;
  const result = await db.rateLimitBucket.deleteMany({
    where: { key: { in: rows.map((row) => row.key) } },
  });
  return result.count;
}