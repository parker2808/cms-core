import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  AUDIT_IP_DELETE_BATCH_MAX,
  deleteExpiredAuditIpRows,
} from '../src/server/audit/audit-ip-retention.ts';
import type { AuditIpPepperConfig } from '../src/server/audit/audit-pepper.ts';
import {
  appendAuditLog,
  AUDIT_LIST_PAGE_SIZE,
  listAuditLogs,
} from '../src/server/audit/audit-repository.ts';
import { normalizeIpForAudit } from '../src/server/audit/ip-normalize.ts';
import {
  createDb,
  getAuditIpRetentionDb,
  getOpsErrorMaintenanceDb,
  getRateLimitMaintenanceDb,
  getRateLimitServiceDb,
} from '../src/server/db/index.ts';
import {
  buildHousekeepingTasks,
  runHousekeeping,
} from '../src/server/housekeeping/run-housekeeping.ts';
import {
  deleteStaleRateLimitBuckets,
  RATE_LIMIT_FAILURE_THRESHOLD,
  RATE_LIMIT_WINDOW_MS,
  recordRateLimitFailure,
} from '../src/server/ratelimit/rate-limit-bucket.ts';
import { copyAuthMutationTree, createStudioLintSandbox } from './auth-temp-sandbox.ts';
import { getAuditIntegrationCleanupDb } from './studio-db-test-handles.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const TIMEOUT_MS = 120_000;

const SENTINEL_V4 = '203.0.113.44';
const SENTINEL_V6 = '2001:db8:dead:beef::cafe';

function testPepper(): AuditIpPepperConfig {
  const pepper = randomBytes(32);
  return { currentKeyVer: 2, peppers: new Map([[2, pepper]]) };
}

function hmacKey(normalized: string, config: AuditIpPepperConfig): string {
  const pepper = config.peppers.get(config.currentKeyVer)!;
  return createHmac('sha256', pepper).update(normalized, 'utf8').digest('hex');
}

test(
  'append in the same transaction rolls back with the change (P2-R48)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for audit TiDB tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
  const githubId = `${Date.now()}`.slice(0, 20);
    try {
      const member = await db.member.create({
        data: {
          githubId,
          login: 'audit-tx',
          role: 'member',
          status: 'active',
        },
      });
      await assert.rejects(
        () =>
          db.$transaction(async (tx) => {
            await tx.member.update({
              where: { id: member.id },
              data: { login: 'mutated' },
            });
            await appendAuditLog(
              db,
              {
                action: 'auth.login.denied',
                outcome: 'denied',
                targetId: githubId,
                meta: { reason: 'ok', forbiddenField: true },
              },
              tx,
            );
          }),
        /unknown field|audit meta/,
      );
      const refreshed = await db.member.findUnique({ where: { id: member.id } });
      assert.equal(refreshed?.login, 'audit-tx');
      assert.equal(
        await integrationPrisma(db).auditLog.count({ where: { targetId: githubId } }),
        0,
      );
    } finally {
      await integrationPrisma(db).member.deleteMany({ where: { githubId } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'AuditIp row stores HMAC keyVer without raw IP (P2-R51 P2-R52 P2-R55)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for audit TiDB tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    const config = testPepper();
    const normalized = normalizeIpForAudit(SENTINEL_V4)!;
    const expectedHmac = hmacKey(normalized, config);
    try {
      const { id } = await appendAuditLog(db, {
        action: 'auth.logout',
        outcome: 'ok',
        clientIp: SENTINEL_V4,
        pepperConfig: config,
      });
      const row = await integrationPrisma(db).auditIp.findUnique({ where: { auditId: id } });
      assert.ok(row);
      assert.equal(row.keyVer, 2);
      assert.equal(row.ipHmac, expectedHmac);
      const blob = JSON.stringify(await integrationPrisma(db).auditLog.findUnique({ where: { id } }));
      assert.ok(!blob.includes(SENTINEL_V4));
      assert.ok(!blob.includes(SENTINEL_V6));
    } finally {
      await integrationPrisma(db).auditIp.deleteMany().catch(() => undefined);
      const cleanupAll = getAuditIntegrationCleanupDb(db);
      await cleanupAll.auditLog.deleteMany().catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'listAuditLogs cursor pagination on TiDB (P2-R49)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for audit TiDB tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    const base = new Date('2026-06-01T12:00:00.000Z');
    const ids: string[] = [];
    try {
      for (let i = 0; i < AUDIT_LIST_PAGE_SIZE + 3; i += 1) {
        const { id } = await appendAuditLog(db, {
          action: 'auth.logout',
          outcome: 'ok',
          targetId: `p-${i}`,
          at: new Date(base.getTime() - i * 1000),
        });
        ids.push(id);
      }
      const page1 = await listAuditLogs(db, { action: 'auth.logout' });
      assert.equal(page1.rows.length, AUDIT_LIST_PAGE_SIZE);
      assert.ok(page1.nextCursor);
      const page2 = await listAuditLogs(db, { action: 'auth.logout' }, page1.nextCursor);
      assert.equal(page2.rows.length, 3);
    } finally {
      const cleanupBatch = getAuditIntegrationCleanupDb(db);
      await cleanupBatch.auditLog.deleteMany({ where: { id: { in: ids } } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'RateLimitBucket upsert and window on TiDB (P2-T15)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for audit TiDB tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    const key = randomBytes(32).toString('hex');
    const now = new Date('2026-06-01T12:00:00.000Z');
    try {
      for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD; i += 1) {
        await recordRateLimitFailure(getRateLimitServiceDb(db), key, now);
      }
      const row = await db.rateLimitBucket.findUnique({ where: { key } });
      assert.ok(row);
      assert.ok(row.count >= RATE_LIMIT_FAILURE_THRESHOLD);
      const expired = new Date(now.getTime() + RATE_LIMIT_WINDOW_MS + 1);
      for (let i = 0; i < RATE_LIMIT_FAILURE_THRESHOLD; i += 1) {
        await recordRateLimitFailure(getRateLimitServiceDb(db), key, expired);
      }
      const rowAfter = await db.rateLimitBucket.findUnique({ where: { key } });
      assert.ok(rowAfter);
      assert.equal(rowAfter.count, RATE_LIMIT_FAILURE_THRESHOLD);
      // Row 10: an unexpired key passed to deleteExpired is kept by the cutoff in the delete.
      assert.equal(await getRateLimitMaintenanceDb(db).rateLimitBucket.deleteExpired([key], now), 0);
      assert.ok(await db.rateLimitBucket.findUnique({ where: { key } }));
    } finally {
      await getRateLimitMaintenanceDb(db).rateLimitBucket
        .deleteExpired([key], new Date('2099-01-01T00:00:00.000Z'))
        .catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'AuditIp retention helper bounded delete (P2-R57)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for audit TiDB tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    const old = new Date('2020-01-01T00:00:00.000Z');
    const auditIds: string[] = [];
    try {
      for (let i = 0; i < AUDIT_IP_DELETE_BATCH_MAX + 5; i += 1) {
        const log = await db.auditLog.create({
          data: { action: 'auth.logout', outcome: 'ok' },
        });
        auditIds.push(log.id);
        await db.auditIp.create({
          data: {
            auditId: log.id,
            ipHmac: randomBytes(32).toString('hex'),
            keyVer: 1,
            at: old,
          },
        });
      }
      const retentionDb = getAuditIpRetentionDb(db);
      const now = new Date('2026-06-01T00:00:00.000Z');
      const deleted = await deleteExpiredAuditIpRows(retentionDb, now);
      assert.equal(deleted, AUDIT_IP_DELETE_BATCH_MAX);
      assert.equal(await deleteExpiredAuditIpRows(retentionDb, now), 5);
      assert.equal(await deleteExpiredAuditIpRows(retentionDb, now), 0);
      // Row 10: an unexpired id passed to deleteExpired is kept by the cutoff in the delete.
      const live = await db.auditLog.create({ data: { action: 'auth.logout', outcome: 'ok' } });
      auditIds.push(live.id);
      await db.auditIp.create({
        data: {
          auditId: live.id,
          ipHmac: randomBytes(32).toString('hex'),
          keyVer: 1,
          at: new Date('2026-05-31T00:00:00.000Z'),
        },
      });
      assert.equal(await retentionDb.auditIp.deleteExpired([live.id], now), 0);
      assert.equal(await integrationPrisma(db).auditIp.count({ where: { auditId: live.id } }), 1);
      const staleDeleted = await deleteStaleRateLimitBuckets(
        getRateLimitMaintenanceDb(db),
        new Date('2099-01-01T00:00:00.000Z'),
        10,
      );
      assert.equal(staleDeleted, 0);
    } finally {
      const cleanup = getAuditIntegrationCleanupDb(db);
      await cleanup.auditIp.deleteMany().catch(() => undefined);
      await cleanup.auditLog.deleteMany({ where: { id: { in: auditIds } } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'mutation: repository append on db instead of tx survives TiDB rollback',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for audit TiDB tests');
      return;
    }

    const sandbox = createStudioLintSandbox();
    copyAuthMutationTree(sandbox);
    const abs = join(sandbox.studioDir, 'src/server/audit/audit-repository.ts');
    const source = readFileSync(abs, 'utf8');
    writeFileSync(
      abs,
      source.replace('const client = tx ?? db;', 'const client = db; /* mutant: ignore tx */'),
    );
    const href = `${pathToFileURL(abs).href}?mut=${Date.now()}`;
    const mod = (await import(href)) as typeof import('../src/server/audit/audit-repository.ts');

    const db = createDb({ url: tidbUrl });
    const githubId = `${Date.now()}9`.slice(0, 20);
    try {
      const member = await db.member.create({
        data: { githubId, login: 'mut-audit', role: 'member', status: 'active' },
      });
      await assert.rejects(
        () =>
          db.$transaction(async (tx) => {
            await tx.member.update({
              where: { id: member.id },
              data: { login: 'rolled' },
            });
            await mod.appendAuditLog(
              db,
              {
                action: 'auth.login.denied',
                outcome: 'denied',
                targetId: githubId,
                meta: { reason: 'mutant' },
              },
              tx,
            );
            throw new Error('rollback');
          }),
        /rollback/,
      );
      const refreshedMember = await db.member.findUnique({ where: { id: member.id } });
      assert.equal(refreshedMember?.login, 'mut-audit');
      assert.equal(
        await integrationPrisma(db).auditLog.count({ where: { targetId: githubId } }),
        1,
        'mutant must leave audit row after transaction rollback',
      );
    } finally {
      sandbox.cleanup();
      await integrationPrisma(db).member.deleteMany({ where: { githubId } }).catch(() => undefined);
      const cleanupGithub = getAuditIntegrationCleanupDb(db);
      await cleanupGithub.auditLog.deleteMany({ where: { targetId: githubId } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'OpsError trim keeps the 200 newest on TiDB across a tied-timestamp cut (P10-R28)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for audit TiDB tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    try {
      // This test owns the OpsError table: it clears the table before seeding and after.
      await integrationPrisma(db).opsError.deleteMany();
      const base = Date.parse('2026-06-01T12:00:00.000Z');
      // 205 rows, ten per second: the 200-row cut falls inside the tie group at second 0.
      // Ids are lowercase and the same length, so TiDB and JS ordering agree.
      const data = Array.from({ length: 205 }, (_, i) => ({
        id: `ops-f3b-${String(i).padStart(3, '0')}`,
        at: new Date(base + Math.floor(i / 10) * 1000),
        route: '/api/trim-test',
        code: 'TRIM_TEST',
        message: 'seeded for the OpsError trim row',
      }));
      await integrationPrisma(db).opsError.createMany({ data });

      assert.equal(await getOpsErrorMaintenanceDb(db).opsError.trimToNewest(500), 5);
      const survivors = await integrationPrisma(db).opsError.findMany({
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      const expected = Array.from(
        { length: 200 },
        (_, i) => `ops-f3b-${String(i + 5).padStart(3, '0')}`,
      );
      assert.deepEqual(
        survivors.map((row) => row.id),
        expected,
      );
      assert.equal(await getOpsErrorMaintenanceDb(db).opsError.trimToNewest(500), 0);
    } finally {
      await integrationPrisma(db).opsError.deleteMany().catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'housekeeping runner on TiDB removes only expired rows and the OpsError excess (P2-R64)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for audit TiDB tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    const now = new Date();
    const past = new Date('2020-01-01T00:00:00.000Z');
    const future = new Date(now.getTime() + 60 * 60 * 1000);
    const auditIds: string[] = [];
    try {
      // This test owns the OpsError table: it clears the table before seeding and after.
      await integrationPrisma(db).opsError.deleteMany();
      const user = await db.user.create({ data: { name: 'CB-HK housekeeping' } });
      const expired = await db.session.create({
        data: { tokenHash: 'cb-hk-session-expired', csrfHash: '0'.repeat(64), userId: user.id, expires: past },
      });
      const live = await db.session.create({
        data: { tokenHash: 'cb-hk-session-live', csrfHash: '0'.repeat(64), userId: user.id, expires: future },
      });
      // Audit rows: two expired, one live. Keys are two expired buckets and one fresh bucket.
      for (const at of [past, past, now]) {
        const log = await db.auditLog.create({ data: { action: 'auth.logout', outcome: 'ok' } });
        auditIds.push(log.id);
        await db.auditIp.create({
          data: { auditId: log.id, ipHmac: randomBytes(32).toString('hex'), keyVer: 1, at },
        });
      }
      await integrationPrisma(db).rateLimitBucket.createMany({
        data: [
          { key: 'cb-hk-stale-1', windowStart: past, count: 1 },
          { key: 'cb-hk-stale-2', windowStart: past, count: 1 },
          { key: 'cb-hk-fresh', windowStart: now, count: 1 },
        ],
      });
      // 202 OpsError rows one second apart: the trim keeps the newest 200 and deletes two.
      const base = Date.parse('2026-06-01T12:00:00.000Z');
      await integrationPrisma(db).opsError.createMany({
        data: Array.from({ length: 202 }, (_, i) => ({
          id: `cb-hk-ops-${String(i).padStart(3, '0')}`,
          at: new Date(base + i * 1000),
          route: '/api/cb-hk',
          code: 'CB_HK',
          message: 'seeded for the housekeeping TiDB row',
        })),
      });

      const result = await runHousekeeping(buildHousekeepingTasks(db, now));
      assert.equal(result.ok, true);
      assert.ok((result.deleted.sessions ?? 0) >= 1);
      assert.ok((result.deleted.auditIp ?? 0) >= 2);
      assert.ok((result.deleted.rateLimit ?? 0) >= 2);
      assert.equal(result.deleted.opsError, 2);

      const sessionRows = await integrationPrisma(db).session.findMany({
        where: { userId: user.id },
        select: { id: true },
      });
      assert.deepEqual(sessionRows.map((row) => row.id), [live.id]);
      assert.notEqual(sessionRows[0]?.id, expired.id);

      const auditRows = await integrationPrisma(db).auditIp.findMany({
        where: { auditId: { in: auditIds } },
        select: { auditId: true },
      });
      assert.deepEqual(auditRows.map((row) => row.auditId), [auditIds[2]]);

      const bucketRows = await integrationPrisma(db).rateLimitBucket.findMany({
        where: { key: { startsWith: 'cb-hk-' } },
        select: { key: true },
      });
      assert.deepEqual(bucketRows.map((row) => row.key), ['cb-hk-fresh']);

      const opsRows = await integrationPrisma(db).opsError.findMany({
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      assert.deepEqual(
        opsRows.map((row) => row.id),
        Array.from({ length: 200 }, (_, i) => `cb-hk-ops-${String(i + 2).padStart(3, '0')}`),
      );

      // A second run finds nothing left to trim.
      const again = await runHousekeeping(buildHousekeepingTasks(db, now));
      assert.equal(again.ok, true);
      assert.equal(again.deleted.opsError, 0);
    } finally {
      await integrationPrisma(db).opsError.deleteMany().catch(() => undefined);
      await integrationPrisma(db)
        .rateLimitBucket.deleteMany({ where: { key: { startsWith: 'cb-hk-' } } })
        .catch(() => undefined);
      await integrationPrisma(db)
        .session.deleteMany({ where: { tokenHash: { startsWith: 'cb-hk-' } } })
        .catch(() => undefined);
      await integrationPrisma(db)
        .auditIp.deleteMany({ where: { auditId: { in: auditIds } } })
        .catch(() => undefined);
      await integrationPrisma(db)
        .auditLog.deleteMany({ where: { id: { in: auditIds } } })
        .catch(() => undefined);
      await integrationPrisma(db)
        .user.deleteMany({ where: { name: 'CB-HK housekeeping' } })
        .catch(() => undefined);
      await db.$disconnect();
    }
  },
);