import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import {
  type IntegrationPrismaClient,
  readFullPrismaClientForIntegrationTests,
} from './studio-integration-db-access.ts';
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
  'Channel',
  'ChannelMove',
  'DeliveryToken',
  'Draft',
  'ItemBlob',
  'Member',
  'OpsCounter',
  'OpsError',
  'Outbox',
  'Project',
  'ProjectMember',
  'ProjectWebhook',
  'RateLimitBucket',
  'Release',
  'ReleaseHead',
  'ReleaseItem',
  'ReleaseProjectChecksum',
  'Session',
  'User',
];

/**
 * Part 3 section 6 indexes on the S3b tables, the Part 8 section 5 Draft table (S4), the S5
 * publish tables and the S6 delivery tables (DeliveryToken, Outbox; ProjectWebhook has none
 * beyond its primary key): 6 unique, 10 secondary. Primary keys excluded.
 */
const EXPECTED_PROJECT_CHANNEL_INDEXES: Record<string, { unique: boolean; columns: string[] }> = {
  'Project.Project_key_key': { unique: true, columns: ['key'] },
  'Project.Project_status_idx': { unique: false, columns: ['status'] },
  'Channel.Channel_projectId_name_key': { unique: true, columns: ['projectId', 'name'] },
  'Channel.Channel_releaseId_idx': { unique: false, columns: ['releaseId'] },
  'Channel.Channel_policy_idx': { unique: false, columns: ['policy'] },
  'ChannelMove.ChannelMove_projectKey_channelName_at_idx': {
    unique: false,
    columns: ['projectKey', 'channelName', 'at'],
  },
  'ChannelMove.ChannelMove_toRelease_idx': { unique: false, columns: ['toRelease'] },
  'Draft.Draft_kind_scope_key_key': { unique: true, columns: ['kind', 'scope', 'key'] },
  'Draft.Draft_scope_idx': { unique: false, columns: ['scope'] },
  'Release.Release_seq_key': { unique: true, columns: ['seq'] },
  'Release.Release_idempotencyKey_key': { unique: true, columns: ['idempotencyKey'] },
  'ReleaseItem.ReleaseItem_blobChecksum_idx': { unique: false, columns: ['blobChecksum'] },
  'DeliveryToken.DeliveryToken_prefix_key': { unique: true, columns: ['prefix'] },
  'DeliveryToken.DeliveryToken_projectId_idx': { unique: false, columns: ['projectId'] },
  'Outbox.Outbox_status_nextAttemptAt_idx': { unique: false, columns: ['status', 'nextAttemptAt'] },
  'Outbox.Outbox_projectId_createdAt_idx': { unique: false, columns: ['projectId', 'createdAt'] },
};

const PROJECT_CHANNEL_TEST_KEYS = ['demo-site', 'demo-site-b'];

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

  await assertProjectChannelSchemaAndRows(client);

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

/** S3b container rows C2 to C8 (design section 4). Fake keys only; rows are removed in finally. */
async function assertProjectChannelSchemaAndRows(client: IntegrationPrismaClient): Promise<void> {
  // C2: relationMode prisma, so the migration adds no SQL foreign keys.
  const fkRows = await client.$queryRaw<Array<{ cnt: bigint }>>`
    SELECT COUNT(*) AS cnt
    FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_TYPE = 'FOREIGN KEY'
  `;
  assert.equal(Number(fkRows[0]?.cnt ?? 0), 0, 'no SQL foreign keys (relationMode prisma)');

  // C3: exact unique and secondary indexes with column order, read from TiDB itself.
  const indexRows = await client.$queryRaw<
    Array<{ TABLE_NAME: string; INDEX_NAME: string; NON_UNIQUE: bigint | number; COLUMN_NAME: string }>
  >`
    SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME IN (
        'Project', 'Channel', 'ChannelMove', 'Draft',
        'ItemBlob', 'Release', 'ReleaseHead', 'ReleaseItem', 'ReleaseProjectChecksum',
        'DeliveryToken', 'Outbox', 'ProjectWebhook'
      )
      AND INDEX_NAME <> 'PRIMARY'
    ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX
  `;
  const actualIndexes: Record<string, { unique: boolean; columns: string[] }> = {};
  for (const row of indexRows) {
    const key = `${row.TABLE_NAME}.${row.INDEX_NAME}`;
    const entry = actualIndexes[key] ?? { unique: Number(row.NON_UNIQUE) === 0, columns: [] };
    entry.columns.push(row.COLUMN_NAME);
    actualIndexes[key] = entry;
  }
  assert.deepEqual(actualIndexes, EXPECTED_PROJECT_CHANNEL_INDEXES);

  try {
    // C6: defaults on create.
    const site = await client.project.create({
      data: { key: 'demo-site', name: 'Demo site', imageHosts: [] },
    });
    const loaded = await client.project.findUniqueOrThrow({ where: { id: site.id } });
    assert.equal(loaded.status, 'active');
    assert.equal(loaded.note, null);
    assert.equal(loaded.packageVersion, null);
    assert.equal(loaded.archivedAt, null);
    assert.deepEqual(loaded.imageHosts, []);

    // C4: duplicate key and a case variant are both rejected (checked on the ci collation).
    await assertUniqueViolation(
      client.project.create({ data: { key: 'demo-site', name: 'Duplicate', imageHosts: [] } }),
      'duplicate Project.key',
    );
    await assertUniqueViolation(
      client.project.create({ data: { key: 'Demo-Site', name: 'Case variant', imageHosts: [] } }),
      'case-variant Project.key',
    );

    const channel = await client.channel.create({ data: { projectId: site.id, name: 'production' } });
    assert.equal(channel.policy, 'latest');
    assert.equal(channel.revision, 1);
    assert.equal(channel.sortOrder, 0);
    assert.equal(channel.releaseId, null);

    // C5: (projectId, name) is unique; the same channel name under another project is accepted.
    await assertUniqueViolation(
      client.channel.create({ data: { projectId: site.id, name: 'production' } }),
      'duplicate (projectId, name)',
    );
    const other = await client.project.create({
      data: { key: 'demo-site-b', name: 'Second site', imageHosts: [] },
    });
    const elsewhere = await client.channel.create({
      data: { projectId: other.id, name: 'production' },
    });
    assert.equal(elsewhere.name, 'production');

    // C7: compare-and-swap on revision.
    const first = await client.channel.updateMany({
      where: { id: channel.id, revision: 1 },
      data: { policy: 'pinned', revision: 2 },
    });
    assert.equal(first.count, 1);
    const stale = await client.channel.updateMany({
      where: { id: channel.id, revision: 1 },
      data: { policy: 'latest', revision: 2 },
    });
    assert.equal(stale.count, 0);

    // C8: history row with null from and to survives deletion of its Channel row.
    const move = await client.channelMove.create({
      data: { projectKey: 'demo-site', channelName: 'production', reason: 'create' },
    });
    await client.channel.delete({ where: { id: channel.id } });
    const survivor = await client.channelMove.findUnique({ where: { id: move.id } });
    assert.ok(survivor, 'ChannelMove row survives Channel deletion');
    assert.equal(survivor.fromRelease, null);
    assert.equal(survivor.toRelease, null);
  } finally {
    await client.channelMove.deleteMany({ where: { projectKey: { in: PROJECT_CHANNEL_TEST_KEYS } } });
    const projects = await client.project.findMany({
      where: { key: { in: PROJECT_CHANNEL_TEST_KEYS } },
      select: { id: true },
    });
    await client.channel.deleteMany({
      where: { projectId: { in: projects.map((project) => project.id) } },
    });
    await client.project.deleteMany({ where: { key: { in: PROJECT_CHANNEL_TEST_KEYS } } });
  }
}

async function assertUniqueViolation(operation: Promise<unknown>, label: string): Promise<void> {
  await assert.rejects(operation, (error: unknown) => {
    assert.equal((error as { code?: unknown }).code, 'P2002', `${label} must fail with P2002`);
    return true;
  });
}

/**
 * A second `migrate deploy` adds no migration row, and the migrated throwaway DB then has no
 * `prisma migrate diff` against prisma/schema.prisma (exit 0 = empty diff).
 */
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

  const { execFileSync, spawnSync } = await import('node:child_process');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: repoRoot,
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: tidbUrl },
  });
  const afterCount = await client.$queryRaw<Array<{ cnt: bigint }>>`
    SELECT COUNT(*) AS cnt FROM _prisma_migrations
  `;
  assert.equal(Number(afterCount[0]?.cnt ?? 0), first);

  // Read-only: compares the migrated throwaway DB with the committed schema (exit 0 = no diff).
  const diff = spawnSync(
    'pnpm',
    [
      'exec',
      'prisma',
      'migrate',
      'diff',
      '--from-config-datasource',
      '--to-schema',
      join(repoRoot, 'prisma', 'schema.prisma'),
      '--exit-code',
    ],
    { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, DATABASE_URL: tidbUrl } },
  );
  assert.equal(
    diff.status,
    0,
    `migrated DB differs from prisma/schema.prisma (exit ${String(diff.status)})\n${diff.stdout}${diff.stderr}`,
  );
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