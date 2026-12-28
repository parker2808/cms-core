/** Outbox claim and retention limits (S6 P9). Owned by db/; delivery/outbox-policy.ts re-exports them. */

/** A row is claimed only while it has made fewer attempts than this. The attempt that makes it eight is the last. */
export const OUTBOX_MAX_ATTEMPTS = 8;

/** A claim holds the row for this long. An expired `sending` lease is claimable again (or failed when exhausted). */
export const OUTBOX_LEASE_SECONDS = 60;

/** Retention: housekeeping deletes `sent` and `stale` rows older than this (design section 6). */
export const OUTBOX_RETENTION_DAYS = 30;
const OUTBOX_RETENTION_MS = OUTBOX_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** Rows per housekeeping delete (one batch per run; the daily run takes the rest on the next day). */
export const OUTBOX_DELETE_BATCH_MAX = 500;

/** Rows created before this instant are past retention. */
export function outboxRetentionCutoff(now: Date): Date {
  return new Date(now.getTime() - OUTBOX_RETENTION_MS);
}
