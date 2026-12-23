import type { OpsErrorMaintenanceDb } from '../db/index.ts';
import { OPS_ERROR_DELETE_BATCH_MAX } from '../db/retention-policy.ts';

/**
 * One bounded trim of OpsError to its newest rows (P10-R28). Rows past one batch wait for the
 * next run; there is no loop. Correct if the trim never runs: the table is only capped, not read.
 */
export function trimOpsErrors(
  db: OpsErrorMaintenanceDb,
  batch = OPS_ERROR_DELETE_BATCH_MAX,
): Promise<number> {
  return db.opsError.trimToNewest(batch);
}
