import type { OutboxMaintenanceDb } from '../db/index.ts';
import { OUTBOX_DELETE_BATCH_MAX } from '../delivery/outbox-policy.ts';

// S6 P9 (design section 6): one batch per housekeeping run of sent and stale Outbox rows older than the retention
// cut-off. Pending, sending and failed rows are never deleted here: failed rows stay for the owner to see.

/** Deletes one batch of expired rows. Returns the number deleted. */
export async function deleteExpiredOutboxRows(db: OutboxMaintenanceDb, now: Date): Promise<number> {
  const ids = await db.outbox.findExpired(now, OUTBOX_DELETE_BATCH_MAX);
  if (ids.length === 0) return 0;
  return db.outbox.deleteExpired(ids, now);
}
