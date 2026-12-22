import type { AuditIpRetentionDb } from '../db/index.ts';
import { AUDIT_IP_DELETE_BATCH_MAX, AUDIT_IP_RETENTION_DAYS } from '../db/retention-policy.ts';

export { AUDIT_IP_DELETE_BATCH_MAX, AUDIT_IP_RETENTION_DAYS };

/**
 * Delete AuditIp rows older than the retention window (P2-R57). Bounded batch (cron wires in S2f3).
 */
export async function deleteExpiredAuditIpRows(
  db: AuditIpRetentionDb,
  now: Date = new Date(),
  batchSize: number = AUDIT_IP_DELETE_BATCH_MAX,
): Promise<number> {
  const bounded = Math.max(1, Math.min(batchSize, AUDIT_IP_DELETE_BATCH_MAX));
  const ids = await db.auditIp.findExpired(now, bounded);
  if (ids.length === 0) return 0;
  return db.auditIp.deleteExpired(ids, now);
}