import type { PrismaClient } from '../../generated/prisma/client.ts';

export const AUDIT_IP_RETENTION_DAYS = 90;
export const AUDIT_IP_DELETE_BATCH_MAX = 500;

export type AuditIpDb = Pick<PrismaClient, 'auditIp'>;

/**
 * Delete AuditIp rows older than the retention window (P2-R57). Bounded batch (cron wires in S2f3).
 */
export async function deleteExpiredAuditIpRows(
  db: AuditIpDb,
  now: Date = new Date(),
  batchSize: number = AUDIT_IP_DELETE_BATCH_MAX,
): Promise<number> {
  const bounded = Math.max(1, Math.min(batchSize, AUDIT_IP_DELETE_BATCH_MAX));
  const cutoff = new Date(now.getTime() - AUDIT_IP_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const rows = await db.auditIp.findMany({
    where: { at: { lt: cutoff } },
    select: { auditId: true },
    take: bounded,
    orderBy: { at: 'asc' },
  });
  if (rows.length === 0) return 0;
  const result = await db.auditIp.deleteMany({
    where: { auditId: { in: rows.map((row) => row.auditId) } },
  });
  return result.count;
}