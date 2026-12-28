import { deleteExpiredAuditIpRows } from '../audit/audit-ip-retention.ts';
import { cleanupExpiredSessions } from '../auth/session-service.ts';
import {
  getAuditIpRetentionDb,
  getOpsErrorMaintenanceDb,
  getOutboxMaintenanceDb,
  getRateLimitMaintenanceDb,
  type StudioDb,
} from '../db/index.ts';
import { deleteStaleRateLimitBuckets } from '../ratelimit/rate-limit-bucket.ts';
import { trimOpsErrors } from './ops-error-trim.ts';
import { deleteExpiredOutboxRows } from './outbox-retention.ts';

// S6 P9: `outbox` deletes sent and stale Outbox rows past the 30-day retention (design section 6).
export const HOUSEKEEPING_KEYS = ['sessions', 'auditIp', 'rateLimit', 'opsError', 'outbox'] as const;
export type HousekeepingKey = (typeof HOUSEKEEPING_KEYS)[number];
export type HousekeepingTasks = Record<HousekeepingKey, () => Promise<number>>;
export type HousekeepingResult = { ok: boolean; deleted: Record<HousekeepingKey, number | null> };

/** Each handle is read inside its own task, so a getter that throws fails only that task. Batch caps are the handles' defaults. */
export function buildHousekeepingTasks(db: StudioDb, now: Date): HousekeepingTasks {
  return {
    sessions: () => cleanupExpiredSessions(db, now),
    auditIp: () => deleteExpiredAuditIpRows(getAuditIpRetentionDb(db), now),
    rateLimit: () => deleteStaleRateLimitBuckets(getRateLimitMaintenanceDb(db), now),
    opsError: () => trimOpsErrors(getOpsErrorMaintenanceDb(db)),
    outbox: () => deleteExpiredOutboxRows(getOutboxMaintenanceDb(db), now),
  };
}

/** Runs each task once, in order. A failed task is null and sets ok to false; no error text is kept. */
export async function runHousekeeping(tasks: HousekeepingTasks): Promise<HousekeepingResult> {
  const deleted: Record<HousekeepingKey, number | null> = {
    sessions: null,
    auditIp: null,
    rateLimit: null,
    opsError: null,
    outbox: null,
  };
  let ok = true;
  for (const key of HOUSEKEEPING_KEYS) {
    try {
      deleted[key] = await tasks[key]();
    } catch {
      ok = false;
    }
  }
  return { ok, deleted };
}
