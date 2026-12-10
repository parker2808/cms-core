import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createDb } from '../src/server/db/index.ts';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const schemaSource = readFileSync(join(repoRoot, 'prisma', 'schema.prisma'), 'utf8');

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';

const EXPECTED_TABLES = [
  'Account',
  'AuditIp',
  'AuditLog',
  'Member',
  'OpsCounter',
  'OpsError',
  'ProjectMember',
  'RateLimitBucket',
  'Session',
  'User',
];

test(
  'TiDB integration (P10-R4 P10-R5 P2-R19 P2-R26 P2-K2): runs when STUDIO_TIDB_TEST_URL is set',
  { timeout: 60_000 },
  async (t) => {
  if (!tidbUrl) {
    if (ciEnabled) {
      throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
    }
    t.skip('Set STUDIO_TIDB_TEST_URL to run TiDB integration tests against a throwaway container');
    return;
  }

  const db = createDb({ url: tidbUrl });
  try {
    const tables = await db.$queryRaw<Array<{ TABLE_NAME: string }>>`
      SELECT TABLE_NAME
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_TYPE = 'BASE TABLE'
        AND TABLE_NAME NOT LIKE '_prisma%'
      ORDER BY TABLE_NAME
    `;
    const names = tables.map((row) => row.TABLE_NAME).sort();
    assert.deepEqual(names, [...EXPECTED_TABLES].sort());

    const enumColumns = await db.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT COUNT(*) AS cnt
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND DATA_TYPE = 'enum'
    `;
    assert.equal(Number(enumColumns[0]?.cnt ?? 0), 0);

    const sessionColumns = await db.$queryRaw<Array<{ COLUMN_NAME: string }>>`
      SELECT COLUMN_NAME
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Session'
    `;
    const sessionNames = new Set(sessionColumns.map((row) => row.COLUMN_NAME));
    assert.ok(sessionNames.has('tokenHash'));
    assert.ok(sessionNames.has('csrfHash'));
    assert.ok(!sessionNames.has('token'));
    assert.ok(![...sessionNames].some((name) => /^ip/i.test(name)));

    const rateColumns = await db.$queryRaw<Array<{ COLUMN_NAME: string }>>`
      SELECT COLUMN_NAME
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'RateLimitBucket'
    `;
    const rateNames = rateColumns.map((row) => row.COLUMN_NAME);
    assert.ok(!rateNames.some((name) => /^ip/i.test(name)));

    const auditIpColumns = await db.$queryRaw<Array<{ COLUMN_NAME: string }>>`
      SELECT COLUMN_NAME
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AuditIp'
    `;
    const auditIpNames = new Set(auditIpColumns.map((row) => row.COLUMN_NAME));
    assert.ok(auditIpNames.has('ipHmac'));
    assert.ok(auditIpNames.has('keyVer'));

    const auditLogColumns = await db.$queryRaw<Array<{ COLUMN_NAME: string }>>`
      SELECT COLUMN_NAME
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AuditLog'
    `;
    const auditLogNames = new Set(auditLogColumns.map((row) => row.COLUMN_NAME));
    for (const column of [
      'id',
      'at',
      'actorId',
      'action',
      'outcome',
    ]) {
      assert.ok(auditLogNames.has(column), `AuditLog missing ${column}`);
    }
    assert.ok(!auditLogNames.has('updatedAt'));

    assert.match(schemaSource, /@@index\(\[expires\]\)/);
    assert.match(schemaSource, /@@index\(\[at\]\)/);

    const githubId = String(Date.now()).slice(-20);
    const created = await db.member.create({
      data: {
        githubId,
        login: 'integration-member',
        role: 'member',
        status: 'active',
      },
    });
    const loaded = await db.member.findUnique({ where: { id: created.id } });
    assert.equal(loaded?.githubId, githubId);
    await db.member.delete({ where: { id: created.id } });

    const beforeCount = await db.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT COUNT(*) AS cnt FROM _prisma_migrations
    `;
    const first = Number(beforeCount[0]?.cnt ?? 0);
    assert.ok(first > 0);

    const { execFileSync } = await import('node:child_process');
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: repoRoot,
      stdio: 'pipe',
      env: { ...process.env, DATABASE_URL: tidbUrl },
    });
    const afterCount = await db.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT COUNT(*) AS cnt FROM _prisma_migrations
    `;
    assert.equal(Number(afterCount[0]?.cnt ?? 0), first);
  } finally {
    await db.$disconnect();
  }
  },
);