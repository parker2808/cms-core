import type {
  RateLimitMaintenanceDb,
  RateLimitServiceDb,
} from '../db/index.ts';

/** Proposed constants (measure and tune in ops, P2-T15). */
export const RATE_LIMIT_FAILURE_THRESHOLD = 5;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const RATE_LIMIT_DELETE_BATCH_MAX = 500;
/** HMAC-SHA256 hex key length for rate-limit buckets. */
export const RATE_LIMIT_KEY_HEX_LEN = 64;
export const RATE_LIMIT_MEMORY_KEY_CAP = 10_000;

type MemoryWindow = {
  failures: number;
  windowStartMs: number;
};

const memoryByKey = new Map<string, MemoryWindow>();

function assertRateLimitKey(key: string): void {
  if (!/^[0-9a-f]{64}$/.test(key)) {
    throw new Error('rate limit key invalid');
  }
}

function windowStartFor(now: Date): Date {
  const startMs = Math.floor(now.getTime() / RATE_LIMIT_WINDOW_MS) * RATE_LIMIT_WINDOW_MS;
  return new Date(startMs);
}

function touchMemoryKey(key: string, next: MemoryWindow): void {
  if (memoryByKey.has(key)) {
    memoryByKey.delete(key);
  }
  memoryByKey.set(key, next);
  while (memoryByKey.size > RATE_LIMIT_MEMORY_KEY_CAP) {
    const oldest = memoryByKey.keys().next().value;
    if (oldest === undefined) break;
    memoryByKey.delete(oldest);
  }
}

function recordMemoryFailure(key: string, now: Date): number {
  const ws = windowStartFor(now).getTime();
  const existing = memoryByKey.get(key);
  if (!existing || existing.windowStartMs !== ws) {
    touchMemoryKey(key, { failures: 1, windowStartMs: ws });
    return 1;
  }
  const failures = existing.failures + 1;
  touchMemoryKey(key, { failures, windowStartMs: ws });
  return failures;
}

function memoryFailures(key: string, now: Date): number {
  const ws = windowStartFor(now).getTime();
  const existing = memoryByKey.get(key);
  if (!existing || existing.windowStartMs !== ws) return 0;
  return existing.failures;
}

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: string }).code === 'P2002'
  );
}

async function upsertRateLimitRow(
  db: RateLimitServiceDb,
  key: string,
  windowStart: Date,
  count: number,
): Promise<void> {
  await db.rateLimitBucket.upsert({
    where: { key },
    create: { key, windowStart, count },
    update: { windowStart, count },
  });
}

async function upsertRateLimitRowWithRetry(
  db: RateLimitServiceDb,
  key: string,
  windowStart: Date,
  count: number,
): Promise<void> {
  try {
    await upsertRateLimitRow(db, key, windowStart, count);
  } catch (error) {
    if (!isUniqueConflict(error)) {
      throw error;
    }
    await upsertRateLimitRow(db, key, windowStart, count);
  }
}

/**
 * Record an auth failure for an HMAC IP key (never a raw IP, P2-R58).
 * In-memory failure counts are per instance until threshold; only then one row is upserted (P2-T15).
 * On unique conflict during concurrent create, retry upsert once (fail-closed on repeated DB errors).
 */
export async function recordRateLimitFailure(
  db: RateLimitServiceDb,
  key: string,
  now: Date = new Date(),
): Promise<void> {
  assertRateLimitKey(key);
  const failures = recordMemoryFailure(key, now);
  if (failures < RATE_LIMIT_FAILURE_THRESHOLD) {
    return;
  }

  await upsertRateLimitRowWithRetry(db, key, windowStartFor(now), failures);
}

/**
 * Fail-closed for auth failure paths when DB errors (documented at call sites in S2f2).
 */
export async function isRateLimited(
  db: RateLimitServiceDb,
  key: string,
  now: Date = new Date(),
): Promise<boolean> {
  assertRateLimitKey(key);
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

/** Spend one slot of a per-instance fixed-window budget (H2a); the memory count is taken after the read, so a throwing read spends nothing. */
export async function consumeRateLimitSlot(
  db: RateLimitServiceDb,
  key: string,
  now: Date = new Date(),
): Promise<boolean> {
  assertRateLimitKey(key);
  if (memoryFailures(key, now) >= RATE_LIMIT_FAILURE_THRESHOLD) return false;
  const row = await db.rateLimitBucket.findUnique({ where: { key } });
  if (row && now.getTime() - row.windowStart.getTime() < RATE_LIMIT_WINDOW_MS && row.count >= RATE_LIMIT_FAILURE_THRESHOLD) return false;
  const count = recordMemoryFailure(key, now);
  if (count > RATE_LIMIT_FAILURE_THRESHOLD) return false;
  if (count === RATE_LIMIT_FAILURE_THRESHOLD) {
    await upsertRateLimitRowWithRetry(db, key, windowStartFor(now), count);
  }
  return true;
}

export async function deleteStaleRateLimitBuckets(
  db: RateLimitMaintenanceDb,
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

/** Test-only: clear in-memory counters between isolated unit cases. */
export function resetRateLimitMemoryForTests(): void {
  memoryByKey.clear();
}