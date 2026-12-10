import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  isRateLimited,
  RATE_LIMIT_FAILURE_THRESHOLD,
  recordRateLimitFailure,
} from '../src/server/ratelimit/rate-limit-bucket.ts';
import { createAuthTestDb } from './auth-fixtures.ts';

const KEY = 'a'.repeat(64);

test('no DB write below threshold', async () => {
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD - 1; i += 1) {
    await recordRateLimitFailure(db, KEY);
  }
  assert.equal((await db.rateLimitBucket.findMany()).length, 0);
});

test('threshold boundary limits', async () => {
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const now = new Date('2026-06-01T12:00:00.000Z');
  for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD; i += 1) {
    await recordRateLimitFailure(db, KEY, now);
  }
  assert.ok(await isRateLimited(db, KEY, now));
});

test('window expiry clears limit', async () => {
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const start = new Date('2026-06-01T12:00:00.000Z');
  for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD; i += 1) {
    await recordRateLimitFailure(db, KEY, start);
  }
  const later = new Date(start.getTime() + 16 * 60 * 1000);
  assert.equal(await isRateLimited(db, KEY, later), false);
});