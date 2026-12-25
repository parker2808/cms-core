import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  isAttemptsExhausted,
  OUTBOX_BACKOFF_SECONDS,
  OUTBOX_BATCH,
  OUTBOX_DELETE_BATCH_MAX,
  OUTBOX_DRAIN_INTERVAL_MS,
  OUTBOX_LEASE_SECONDS,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_RETENTION_DAYS,
  outboxRetentionCutoff,
  retryDelaySeconds,
} from '../src/server/delivery/outbox-policy.ts';

// S6 P9 (design section 6): the drain's constants and its backoff table. The table is literal here, not read back
// from the module, so a change to the policy must change this test as well.

test('S6 P9 policy: eight attempts, a 60 s lease, five per pass, one drain per 60 s', () => {
  assert.equal(OUTBOX_MAX_ATTEMPTS, 8);
  assert.equal(OUTBOX_LEASE_SECONDS, 60);
  assert.equal(OUTBOX_BATCH, 5);
  assert.equal(OUTBOX_DRAIN_INTERVAL_MS, 60_000);
});

test('S6 P9 backoff: 1 m, 5 m, 30 m, 2 h, then 12 h for the last three retries', () => {
  assert.deepEqual([...OUTBOX_BACKOFF_SECONDS], [60, 300, 1800, 7200, 43200, 43200, 43200]);
  const delays = [1, 2, 3, 4, 5, 6, 7].map((attempts) => retryDelaySeconds(attempts));
  assert.deepEqual(delays, [60, 300, 1800, 7200, 43200, 43200, 43200]);
});

test('S6 P9 backoff: the eighth failure has no retry, and an impossible count is refused', () => {
  assert.equal(isAttemptsExhausted(7), false);
  assert.equal(isAttemptsExhausted(8), true);
  assert.throws(() => retryDelaySeconds(8), /no retry/);
  assert.throws(() => retryDelaySeconds(9), /no retry/);
  assert.throws(() => retryDelaySeconds(0), /no retry/);
  assert.throws(() => retryDelaySeconds(1.5), /no retry/);
});

test('S6 P9 retention: 30 days, a batch of 500, and the cut-off is exactly 30 days before now', () => {
  assert.equal(OUTBOX_RETENTION_DAYS, 30);
  assert.equal(OUTBOX_DELETE_BATCH_MAX, 500);
  const now = new Date('2026-12-25T00:00:00.000Z');
  assert.equal(outboxRetentionCutoff(now).toISOString(), '2026-11-25T00:00:00.000Z');
});
