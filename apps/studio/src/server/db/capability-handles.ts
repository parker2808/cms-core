import { readStudioDbInternal } from './studio-db-internal.ts';
import type {
  AuditIntegrationCleanupDb,
  AuditIpRetentionDb,
  RateLimitMaintenanceDb,
  RateLimitServiceDb,
  StudioDb,
} from './studio-db-types.ts';

export function getAuditIpRetentionDb(studio: StudioDb): AuditIpRetentionDb {
  const { client } = readStudioDbInternal(studio);
  return {
    auditIp: {
      findMany: client.auditIp.findMany.bind(client.auditIp),
      deleteMany: client.auditIp.deleteMany.bind(client.auditIp),
    },
  };
}

export function getRateLimitMaintenanceDb(studio: StudioDb): RateLimitMaintenanceDb {
  const { client } = readStudioDbInternal(studio);
  return {
    rateLimitBucket: {
      findMany: client.rateLimitBucket.findMany.bind(client.rateLimitBucket),
      deleteMany: client.rateLimitBucket.deleteMany.bind(client.rateLimitBucket),
    },
  };
}

export function getAuditIntegrationCleanupDb(studio: StudioDb): AuditIntegrationCleanupDb {
  const { client } = readStudioDbInternal(studio);
  return {
    auditLog: {
      deleteMany: client.auditLog.deleteMany.bind(client.auditLog),
    },
    auditIp: {
      deleteMany: client.auditIp.deleteMany.bind(client.auditIp),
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