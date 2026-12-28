// S6 P9 (design section 6, Revision 1 R1.2 item 5): the Outbox drain policy as constants and two pure functions.
// Every time in the Outbox is the database clock (UTC_TIMESTAMP(3)); this module only gives the delays, which the
// SQL adds to that clock. Nothing here reads a clock.
// The limits the db layer enforces live in db/outbox-limits.ts (db/ imports nothing from delivery/).

import { OUTBOX_MAX_ATTEMPTS } from '../db/outbox-limits.ts';

export {
  OUTBOX_DELETE_BATCH_MAX,
  OUTBOX_LEASE_SECONDS,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_RETENTION_DAYS,
  outboxRetentionCutoff,
} from '../db/outbox-limits.ts';

/** Candidates per drain pass. */
export const OUTBOX_BATCH = 5;

/** Read-triggered drains (delivery requests, the owner's list) run at most once per this interval per instance. */
export const OUTBOX_DRAIN_INTERVAL_MS = 60_000;

/**
 * Delay after the failure that made `attempts` attempts so far (1 to 7). The eighth failure makes the row `failed`.
 * Part 9 lists five delays; the repeated 12 h for attempts 5 to 7 is this design's choice (design section 6).
 */
export const OUTBOX_BACKOFF_SECONDS: readonly number[] = [60, 300, 1800, 7200, 43200, 43200, 43200];

/**
 * A row that could not be tried (missing or unusable key, failed decision read) gives its attempt back and waits this
 * long before the next try. Without the wait such rows stay the oldest due and fill every batch, starving healthy rows.
 */
export const OUTBOX_RELEASE_DELAY_SECONDS = 300;

/** True once a row has used every attempt; such a failure makes it `failed`. */
export function isAttemptsExhausted(attempts: number): boolean {
  return attempts >= OUTBOX_MAX_ATTEMPTS;
}

/**
 * Seconds until the next attempt, after the failure that made `attempts` attempts so far. Throws for an exhausted or
 * impossible count, so a caller cannot schedule a retry the policy does not allow.
 */
export function retryDelaySeconds(attempts: number): number {
  if (!Number.isInteger(attempts) || attempts < 1 || isAttemptsExhausted(attempts)) {
    throw new Error('outbox has no retry after this attempt count');
  }
  const delay = OUTBOX_BACKOFF_SECONDS[attempts - 1];
  if (delay === undefined) throw new Error('outbox has no retry after this attempt count');
  return delay;
}
