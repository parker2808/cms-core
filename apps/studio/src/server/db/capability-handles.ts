import type {
  AuditIpRetentionDb,
  RateLimitMaintenanceDb,
  RateLimitServiceDb,
  StudioDb,
} from './studio-db-types.ts';
import { readPrismaClientInStudioDbModule } from './wrap-studio-db.ts';

export function getAuditIpRetentionDb(studio: StudioDb): AuditIpRetentionDb {
  const client = readPrismaClientInStudioDbModule(studio);
  return {
    auditIp: {
      findMany: client.auditIp.findMany.bind(client.auditIp),
      deleteMany: client.auditIp.deleteMany.bind(client.auditIp),
    },
  };
}

export function getRateLimitMaintenanceDb(studio: StudioDb): RateLimitMaintenanceDb {
  const client = readPrismaClientInStudioDbModule(studio);
  return {
    rateLimitBucket: {
      findMany: client.rateLimitBucket.findMany.bind(client.rateLimitBucket),
      deleteMany: client.rateLimitBucket.deleteMany.bind(client.rateLimitBucket),
    },
  };
}

export function getRateLimitServiceDb(studio: StudioDb): RateLimitServiceDb {
  return {
    rateLimitBucket: {
      findUnique: studio.rateLimitBucket.findUnique.bind(studio.rateLimitBucket),
      upsert: studio.rateLimitBucket.upsert.bind(studio.rateLimitBucket),
    },
  };
}