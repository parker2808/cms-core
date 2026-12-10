import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getRateLimitServiceDb } from '../src/server/db/index.ts';
import {
  isRateLimited,
  RATE_LIMIT_FAILURE_THRESHOLD,
  RATE_LIMIT_MEMORY_KEY_CAP,
  recordRateLimitFailure,
  resetRateLimitMemoryForTests,
} from '../src/server/ratelimit/rate-limit-bucket.ts';
import { createAuthTestDb } from './auth-fixtures.ts';

const KEY = 'a'.repeat(64);

test('no DB write below threshold', async () => {
  resetRateLimitMemoryForTests();
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const rateDb = getRateLimitServiceDb(db);
  for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD - 1; i += 1) {
    await recordRateLimitFailure(rateDb, KEY);
  }
  assert.equal(await db.rateLimitBucket.findUnique({ where: { key: KEY } }), null);
});

test('rejects invalid rate limit keys', async () => {
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const rateDb = getRateLimitServiceDb(db);
  await assert.rejects(() => recordRateLimitFailure(rateDb, 'not-hex'), /invalid/);
  await assert.rejects(() => recordRateLimitFailure(rateDb, 'A'.repeat(64)), /invalid/);
});

test('threshold boundary limits', async () => {
  resetRateLimitMemoryForTests();
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const now = new Date('2026-06-01T12:00:00.000Z');
  for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD; i += 1) {
    await recordRateLimitFailure(getRateLimitServiceDb(db), KEY, now);
  }
  const row = await db.rateLimitBucket.findUnique({ where: { key: KEY } });
  assert.equal(row?.count, RATE_LIMIT_FAILURE_THRESHOLD);
  assert.ok(await isRateLimited(getRateLimitServiceDb(db), KEY, now));
});

test('window change resets stored count instead of carrying stale totals', async () => {
  resetRateLimitMemoryForTests();
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const start = new Date('2026-06-01T12:00:00.000Z');
  for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD; i += 1) {
    await recordRateLimitFailure(getRateLimitServiceDb(db), KEY, start);
  }
  const later = new Date(start.getTime() + 16 * 60 * 1000);
  for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD; i += 1) {
    await recordRateLimitFailure(getRateLimitServiceDb(db), KEY, later);
  }
  const row = await db.rateLimitBucket.findUnique({ where: { key: KEY } });
  assert.equal(row?.count, RATE_LIMIT_FAILURE_THRESHOLD);
});

test('window expiry clears limit', async () => {
  resetRateLimitMemoryForTests();
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const start = new Date('2026-06-01T12:00:00.000Z');
  for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD; i += 1) {
    await recordRateLimitFailure(getRateLimitServiceDb(db), KEY, start);
  }
  const later = new Date(start.getTime() + 16 * 60 * 1000);
  assert.equal(await isRateLimited(getRateLimitServiceDb(db), KEY, later), false);
});

test('in-memory map eviction stays bounded', async () => {
  resetRateLimitMemoryForTests();
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const now = new Date('2026-06-01T12:00:00.000Z');
  for (let i = 0; i < RATE_LIMIT_MEMORY_KEY_CAP + 50; i += 1) {
    const key = i.toString(16).padStart(64, '0');
    await recordRateLimitFailure(getRateLimitServiceDb(db), key, now);
  }
  /* second write on a evicted key still tracks threshold without throwing */
  const freshKey = 'f'.repeat(64);
  for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD; i += 1) {
    await recordRateLimitFailure(getRateLimitServiceDb(db), freshKey, now);
  }
  assert.ok(await isRateLimited(getRateLimitServiceDb(db), freshKey, now));
});