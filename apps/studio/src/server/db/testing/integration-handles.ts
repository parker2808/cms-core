import type { AuditIntegrationCleanupDb, StudioDb } from '../studio-db-types.ts';
import { readPrismaClientInStudioDbModule } from '../wrap-studio-db.ts';

/** TiDB integration cleanup only (not exported from db/index.ts). */
export function getAuditIntegrationCleanupDb(studio: StudioDb): AuditIntegrationCleanupDb {
  const client = readPrismaClientInStudioDbModule(studio);
  return {
    auditLog: {
      deleteMany: client.auditLog.deleteMany.bind(client.auditLog),
    },
    auditIp: {
      deleteMany: client.auditIp.deleteMany.bind(client.auditIp),
    },
  };
}