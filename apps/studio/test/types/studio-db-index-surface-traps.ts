/**
 * Type traps: every db/index.ts export path must not expose audit/rate destructive ops
 * except retention/maintenance handles from getAuditIpRetentionDb and getRateLimitMaintenanceDb.
 */
import type { StudioDb, StudioTx } from '../../src/server/db/index.ts';
import {
  getAuditIpRetentionDb,
  getHealthProbeDb,
  getOpsErrorMaintenanceDb,
  getOpsErrorRecorderDb,
  getRateLimitMaintenanceDb,
  getRateLimitServiceDb,
  getSessionMaintenanceDb,
} from '../../src/server/db/index.ts';

declare const db: StudioDb;

async function studioDbAuditSurfaceTraps() {
  // @ts-expect-error auditLog.deleteMany is not on StudioDb
  await db.auditLog.deleteMany({ where: { id: 'x' } });
  // @ts-expect-error auditIp.deleteMany is not on StudioDb
  await db.auditIp.deleteMany({ where: { auditId: 'a' } });
  // @ts-expect-error rateLimitBucket.deleteMany is not on StudioDb
  await db.rateLimitBucket.deleteMany({ where: { key: 'k' } });
  // @ts-expect-error member.delete is not on StudioDb
  await db.member.delete({ where: { id: 'm' } });
  // @ts-expect-error member.count is not on StudioDb
  await db.member.count();
  // @ts-expect-error member.findMany is not on StudioDb
  await db.member.findMany();
  // @ts-expect-error auditIp.findMany is not on StudioDb (retention handle only)
  await db.auditIp.findMany();

  await db.$transaction(async (tx: StudioTx) => {
    // @ts-expect-error auditIp.findMany is not on StudioTx
    await tx.auditIp.findMany();
    void tx.lockOwnerRows;
  });

  const retention = getAuditIpRetentionDb(db);
  // @ts-expect-error auditIp.deleteMany is not on AuditIpRetentionDb (deleteExpired only)
  await retention.auditIp.deleteMany({ where: { auditId: 'a' } });
  // @ts-expect-error auditIp.findMany is not on AuditIpRetentionDb (findExpired only)
  await retention.auditIp.findMany();
  const sessions = getSessionMaintenanceDb(db);
  // @ts-expect-error session.deleteMany is not on SessionMaintenanceDb (deleteExpired only)
  await sessions.session.deleteMany({ where: { id: 'a' } });
  // @ts-expect-error session.findMany is not on SessionMaintenanceDb (findExpired only)
  await sessions.session.findMany();
  // @ts-expect-error rateLimitBucket.deleteMany is not on RateLimitMaintenanceDb (deleteExpired only)
  void getRateLimitMaintenanceDb(db).rateLimitBucket.deleteMany;
  // @ts-expect-error rateLimitBucket.findMany is not on RateLimitMaintenanceDb (findExpired only)
  void getRateLimitMaintenanceDb(db).rateLimitBucket.findMany;
  void getRateLimitServiceDb(db).rateLimitBucket.upsert;
  const probe = getHealthProbeDb(db);
  // @ts-expect-error health probe exposes ping and appliedMigrationNames only
  void probe.auditLog;
  // @ts-expect-error opsError is not on StudioDb (maintenance handle only)
  void db.opsError;
  const opsErrors = getOpsErrorMaintenanceDb(db);
  // @ts-expect-error opsError.deleteMany is not on OpsErrorMaintenanceDb (trimToNewest only)
  void opsErrors.opsError.deleteMany;
  // @ts-expect-error opsError.findMany is not on OpsErrorMaintenanceDb (trimToNewest only)
  void opsErrors.opsError.findMany;
  // S5 P7: the integrity recorder is create-only; it is the only route to an OpsError create.
  const recorder = getOpsErrorRecorderDb(db);
  void recorder.opsError.create;
  // @ts-expect-error opsError.findMany is not on OpsErrorRecorderDb (create only)
  void recorder.opsError.findMany;
  // @ts-expect-error opsError.deleteMany is not on OpsErrorRecorderDb (create only)
  void recorder.opsError.deleteMany;
}

void studioDbAuditSurfaceTraps;