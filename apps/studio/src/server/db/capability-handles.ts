import {
  AUDIT_IP_DELETE_BATCH_MAX,
  auditIpCutoff,
  OPS_ERROR_DELETE_BATCH_MAX,
  OPS_ERROR_KEEP_NEWEST,
  RATE_LIMIT_DELETE_BATCH_MAX,
  rateLimitCutoff,
  SESSION_DELETE_BATCH_MAX,
} from './retention-policy.ts';
import type {
  AuditIpRetentionDb,
  OpsErrorMaintenanceDb,
  OpsErrorRecorderDb,
  RateLimitMaintenanceDb,
  RateLimitServiceDb,
  SessionMaintenanceDb,
  StudioDb,
} from './studio-db-types.ts';
import { readPrismaClientInStudioDbModule } from './wrap-studio-db.ts';

export function getAuditIpRetentionDb(studio: StudioDb): AuditIpRetentionDb {
  const client = readPrismaClientInStudioDbModule(studio);
  return {
    auditIp: {
      async findExpired(now, take) {
        if (!Number.isInteger(take)) throw new Error('take must be an integer');
        const rows = await client.auditIp.findMany({
          where: { at: { lt: auditIpCutoff(now) } },
          select: { auditId: true },
          take: Math.min(Math.max(take, 1), AUDIT_IP_DELETE_BATCH_MAX),
          orderBy: { at: 'asc' },
        });
        return rows.map((row) => row.auditId);
      },
      async deleteExpired(ids, now) {
        if (ids.length === 0) return 0;
        if (ids.length > AUDIT_IP_DELETE_BATCH_MAX) throw new Error('too many ids');
        const result = await client.auditIp.deleteMany({
          where: { auditId: { in: ids }, at: { lt: auditIpCutoff(now) } },
        });
        return result.count;
      },
    },
  };
}

/** Session sweep uses studio.session (not the raw client), so in-memory fakes keep working. */
export function getSessionMaintenanceDb(studio: StudioDb): SessionMaintenanceDb {
  return {
    session: {
      async findExpired(now, take) {
        if (!Number.isInteger(take)) throw new Error('take must be an integer');
        const rows = await studio.session.findMany({
          where: { expires: { lt: now } },
          select: { id: true },
          take: Math.min(Math.max(take, 1), SESSION_DELETE_BATCH_MAX),
          orderBy: { expires: 'asc' },
        });
        return rows.map((row) => row.id);
      },
      async deleteExpired(ids, now) {
        if (ids.length === 0) return 0;
        if (ids.length > SESSION_DELETE_BATCH_MAX) throw new Error('too many ids');
        const result = await studio.session.deleteMany({
          where: { id: { in: ids }, expires: { lt: now } },
        });
        return result.count;
      },
    },
  };
}

export function getRateLimitMaintenanceDb(studio: StudioDb): RateLimitMaintenanceDb {
  const client = readPrismaClientInStudioDbModule(studio);
  return {
    rateLimitBucket: {
      async findExpired(now, take) {
        if (!Number.isInteger(take)) throw new Error('take must be an integer');
        const rows = await client.rateLimitBucket.findMany({
          where: { windowStart: { lt: rateLimitCutoff(now) } },
          select: { key: true },
          take: Math.min(Math.max(take, 1), RATE_LIMIT_DELETE_BATCH_MAX),
          orderBy: { windowStart: 'asc' },
        });
        return rows.map((row) => row.key);
      },
      async deleteExpired(keys, now) {
        if (keys.length === 0) return 0;
        if (keys.length > RATE_LIMIT_DELETE_BATCH_MAX) throw new Error('too many keys');
        const result = await client.rateLimitBucket.deleteMany({
          where: { key: { in: keys }, windowStart: { lt: rateLimitCutoff(now) } },
        });
        return result.count;
      },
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

/**
 * Create-only handle for one integrity row (S5 P7, R2.3). Only src/server/releases/integrity.ts may import it
 * (lint, importBans recorder). It exposes no read and no delete.
 */
export function getOpsErrorRecorderDb(studio: StudioDb): OpsErrorRecorderDb {
  const client = readPrismaClientInStudioDbModule(studio);
  return {
    opsError: {
      async create(row) {
        await client.opsError.create({
          data: { id: row.id, route: row.route, code: row.code, message: row.message },
        });
      },
    },
  };
}

/** Newest-first by (at, id); skip keeps the newest rows and the id tie-break makes the cut deterministic. */
export function getOpsErrorMaintenanceDb(studio: StudioDb): OpsErrorMaintenanceDb {
  const client = readPrismaClientInStudioDbModule(studio);
  return {
    opsError: {
      async trimToNewest(take) {
        if (!Number.isInteger(take)) throw new Error('take must be an integer');
        const rows = await client.opsError.findMany({
          orderBy: [{ at: 'desc' }, { id: 'desc' }],
          skip: OPS_ERROR_KEEP_NEWEST,
          take: Math.min(Math.max(take, 1), OPS_ERROR_DELETE_BATCH_MAX),
          select: { id: true },
        });
        if (rows.length === 0) return 0;
        const result = await client.opsError.deleteMany({
          where: { id: { in: rows.map((row) => row.id) } },
        });
        return result.count;
      },
    },
  };
}