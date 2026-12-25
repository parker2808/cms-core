// S6 P9 (design section 6, Revision 1 R1.2 item 5): the Outbox drain policy as constants and two pure functions.
// Every time in the Outbox is the database clock (UTC_TIMESTAMP(3)); this module only gives the delays, which the
// SQL adds to that clock. Nothing here reads a clock.

/** A row is claimed only while it has made fewer attempts than this. The attempt that makes it eight is the last. */
export const OUTBOX_MAX_ATTEMPTS = 8;

/** A claim holds the row for this long. An expired `sending` lease is claimable again (or failed when exhausted). */
export const OUTBOX_LEASE_SECONDS = 60;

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

/** Retention: housekeeping deletes `sent` and `stale` rows older than this (design section 6). */
export const OUTBOX_RETENTION_DAYS = 30;
const OUTBOX_RETENTION_MS = OUTBOX_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** Rows per housekeeping delete (one batch per run; the daily run takes the rest on the next day). */
export const OUTBOX_DELETE_BATCH_MAX = 500;

/** Rows created before this instant are past retention. */
export function outboxRetentionCutoff(now: Date): Date {
  return new Date(now.getTime() - OUTBOX_RETENTION_MS);
}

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
