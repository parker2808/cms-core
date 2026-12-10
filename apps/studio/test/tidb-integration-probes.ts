import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { readFullPrismaClientForIntegrationTests } from './studio-integration-db-access.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';

const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
);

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

export async function assertTiDbSchemaAndMemberRoundTrip(
  studio: StudioDb,
  schemaSource: string,
): Promise<void> {
  const client = readFullPrismaClientForIntegrationTests(studio);

  const tables = await client.$queryRaw<Array<{ TABLE_NAME: string }>>`
    SELECT TABLE_NAME
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_TYPE = 'BASE TABLE'
      AND TABLE_NAME NOT LIKE '_prisma%'
    ORDER BY TABLE_NAME
  `;
  const names = tables.map((row) => row.TABLE_NAME).sort();
  assert.deepEqual(names, [...EXPECTED_TABLES].sort());

  const enumColumns = await client.$queryRaw<Array<{ cnt: bigint }>>`
    SELECT COUNT(*) AS cnt
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND DATA_TYPE = 'enum'
  `;
  assert.equal(Number(enumColumns[0]?.cnt ?? 0), 0);

  const sessionColumns = await client.$queryRaw<Array<{ COLUMN_NAME: string }>>`
    SELECT COLUMN_NAME
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Session'
  `;
  const sessionNames = new Set(sessionColumns.map((row) => row.COLUMN_NAME));
  assert.ok(sessionNames.has('tokenHash'));
  assert.ok(sessionNames.has('csrfHash'));
  assert.ok(!sessionNames.has('token'));
  assert.ok(![...sessionNames].some((name) => /^ip/i.test(name)));

  const rateColumns = await client.$queryRaw<Array<{ COLUMN_NAME: string }>>`
    SELECT COLUMN_NAME
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'RateLimitBucket'
  `;
  const rateNames = rateColumns.map((row) => row.COLUMN_NAME);
  assert.ok(!rateNames.some((name) => /^ip/i.test(name)));

  const auditIpColumns = await client.$queryRaw<Array<{ COLUMN_NAME: string }>>`
    SELECT COLUMN_NAME
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AuditIp'
  `;
  const auditIpNames = new Set(auditIpColumns.map((row) => row.COLUMN_NAME));
  assert.ok(auditIpNames.has('ipHmac'));
  assert.ok(auditIpNames.has('keyVer'));

  const auditLogColumns = await client.$queryRaw<Array<{ COLUMN_NAME: string }>>`
    SELECT COLUMN_NAME
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'AuditLog'
  `;
  const auditLogNames = new Set(auditLogColumns.map((row) => row.COLUMN_NAME));
  for (const column of ['id', 'at', 'actorId', 'action', 'outcome']) {
    assert.ok(auditLogNames.has(column), `AuditLog missing ${column}`);
  }
  assert.ok(!auditLogNames.has('updatedAt'));

  assert.match(schemaSource, /@@index\(\[expires\]\)/);
  assert.match(schemaSource, /@@index\(\[at\]\)/);

  const githubId = String(Date.now()).slice(-20);
  const created = await studio.member.create({
    data: {
      githubId,
      login: 'integration-member',
      role: 'member',
      status: 'active',
    },
  });
  const loaded = await studio.member.findUnique({ where: { id: created.id } });
  assert.equal(loaded?.githubId, githubId);
  await integrationPrisma(studio).member.delete({ where: { id: created.id } });
}

export async function assertPrismaMigrateDeployIsIdempotent(
  studio: StudioDb,
  tidbUrl: string,
): Promise<void> {
  const client = readFullPrismaClientForIntegrationTests(studio);
  const beforeCount = await client.$queryRaw<Array<{ cnt: bigint }>>`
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
  const afterCount = await client.$queryRaw<Array<{ cnt: bigint }>>`
    SELECT COUNT(*) AS cnt FROM _prisma_migrations
  `;
  assert.equal(Number(afterCount[0]?.cnt ?? 0), first);
}

export async function probeTiDbTransactionDiagnostics(
  studio: StudioDb,
): Promise<{ tidb_txn_mode: string; transaction_isolation: string }> {
  const client = readFullPrismaClientForIntegrationTests(studio);
  const rows = await client.$queryRaw<
    Array<{ tidb_txn_mode: string; transaction_isolation: string }>
  >`SELECT @@tidb_txn_mode AS tidb_txn_mode, @@transaction_isolation AS transaction_isolation`;
  const row = rows[0];
  if (!row) {
    throw new Error('tidb txn mode probe returned no row');
  }
  return row;
}

export function readPrismaSchemaForTiDbIntegration(): string {
  return readFileSync(join(repoRoot, 'prisma', 'schema.prisma'), 'utf8');
}