import {
  OUTBOX_DELETE_BATCH_MAX,
  OUTBOX_LEASE_SECONDS,
  OUTBOX_MAX_ATTEMPTS,
  outboxRetentionCutoff,
} from '../delivery/outbox-policy.ts';
import {
  claimOutboxRowOnTransaction,
  failExhaustedLeasesOnTransaction,
  findOutboxCandidatesOnTransaction,
  finishOutboxRowOnTransaction,
  readOutboxSendTargetOnTransaction,
} from './outbox-claim.ts';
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
  DeliveryReadDb,
  OpsErrorMaintenanceDb,
  OpsErrorRecorderDb,
  OutboxDrainDb,
  OutboxMaintenanceDb,
  RateLimitMaintenanceDb,
  RateLimitServiceDb,
  SessionMaintenanceDb,
  StudioDb,
} from './studio-db-types.ts';
import { readPrismaClientInStudioDbModule } from './wrap-studio-db.ts';

const OUTBOX_TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;
const OUTBOX_EXPIRED_STATUSES: string[] = ['sent', 'stale'];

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

/**
 * Drain handle (S6 P9). Only src/server/delivery/drain.ts may import it. The send decision is one locking transaction,
 * and the claim and finish are counted raw statements; no method here calls the network.
 */
export function getOutboxDrainDb(studio: StudioDb): OutboxDrainDb {
  const client = readPrismaClientInStudioDbModule(studio);
  const limits = { maxAttempts: OUTBOX_MAX_ATTEMPTS, leaseSeconds: OUTBOX_LEASE_SECONDS };
  // Each method is one transaction of the statements in db/outbox-claim.ts; the policy values are passed in here.
  return {
    findCandidates: (limit) =>
      client.$transaction((tx) => findOutboxCandidatesOnTransaction(tx, limit, OUTBOX_MAX_ATTEMPTS), OUTBOX_TX_OPTIONS),
    failExhaustedLeases: () =>
      client.$transaction((tx) => failExhaustedLeasesOnTransaction(tx, OUTBOX_MAX_ATTEMPTS), OUTBOX_TX_OPTIONS),
    claim: (id, claimToken) =>
      client.$transaction((tx) => claimOutboxRowOnTransaction(tx, id, claimToken, limits), OUTBOX_TX_OPTIONS),
    readSendTarget: (row) =>
      client.$transaction((tx) => readOutboxSendTargetOnTransaction(tx, row), OUTBOX_TX_OPTIONS),
    finish: (id, claimToken, finish) =>
      client.$transaction((tx) => finishOutboxRowOnTransaction(tx, id, claimToken, finish), OUTBOX_TX_OPTIONS),
  };
}

/** Retention handle for the housekeeping cron (S6 P9): sent and stale rows only, by created time, in batches. */
export function getOutboxMaintenanceDb(studio: StudioDb): OutboxMaintenanceDb {
  const client = readPrismaClientInStudioDbModule(studio);
  return {
    outbox: {
      async findExpired(now, take) {
        if (!Number.isInteger(take)) throw new Error('take must be an integer');
        const rows = await client.outbox.findMany({
          where: { status: { in: OUTBOX_EXPIRED_STATUSES }, createdAt: { lt: outboxRetentionCutoff(now) } },
          select: { id: true },
          take: Math.min(Math.max(take, 1), OUTBOX_DELETE_BATCH_MAX),
          orderBy: { createdAt: 'asc' },
        });
        return rows.map((row) => row.id);
      },
      async deleteExpired(ids, now) {
        if (ids.length === 0) return 0;
        if (ids.length > OUTBOX_DELETE_BATCH_MAX) throw new Error('too many ids');
        const result = await client.outbox.deleteMany({
          where: {
            id: { in: ids },
            status: { in: OUTBOX_EXPIRED_STATUSES },
            createdAt: { lt: outboxRetentionCutoff(now) },
          },
        });
        return result.count;
      },
    },
  };
}

/**
 * Narrow read handle for GET /api/delivery/v1 (S6 P6, design section 4). Plain findUnique and findMany reads, plus one
 * conditional DeliveryToken UPDATE (the touch). No create, delete, raw SQL or audit access. Lookups use the stored
 * unique keys; exact name and key comparisons are done by the caller, because collation may be case-insensitive.
 */
export function getDeliveryDb(studio: StudioDb): DeliveryReadDb {
  const client = readPrismaClientInStudioDbModule(studio);
  return {
    async findTokenByPrefix(prefix) {
      return client.deliveryToken.findUnique({
        where: { prefix },
        select: { id: true, projectId: true, hash: true, channelName: true, revokedAt: true, lastUsedAt: true },
      });
    },
    async touchToken(id, staleBefore, now, lastPackage) {
      await client.deliveryToken.updateMany({
        where: { id, OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: staleBefore } }] },
        data: lastPackage === null ? { lastUsedAt: now } : { lastUsedAt: now, lastPackage },
      });
    },
    async findProjectById(id) {
      return client.project.findUnique({ where: { id }, select: { id: true, key: true, imageHosts: true } });
    },
    async findChannel(projectId, name) {
      return client.channel.findUnique({
        where: { projectId_name: { projectId, name } },
        select: { name: true, releaseId: true, revision: true },
      });
    },
    async findProjectChecksum(releaseId, projectKey) {
      const row = await client.releaseProjectChecksum.findUnique({
        where: { releaseId_projectKey: { releaseId, projectKey } },
        select: { checksum: true },
      });
      return row?.checksum ?? null;
    },
    async findRelease(id) {
      return client.release.findUnique({
        where: { id },
        select: { id: true, seq: true, checksum: true, minPackage: true, createdAt: true },
      });
    },
    async findItems(releaseId, scopes) {
      return client.releaseItem.findMany({
        where: { releaseId, scope: { in: scopes } },
        select: { kind: true, scope: true, key: true, blobChecksum: true },
        orderBy: [{ kind: 'asc' }, { scope: 'asc' }, { key: 'asc' }],
      });
    },
    async findBlobs(checksums) {
      return client.itemBlob.findMany({
        where: { checksum: { in: checksums } },
        select: { checksum: true, doc: true },
      });
    },
  };
}
