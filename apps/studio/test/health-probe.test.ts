import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getHealthProbeDb } from '../src/server/db/index.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';

// Delegate ops that wrapPrismaClientAsStudioDb binds; the probe never calls them.
const DELEGATE_OPS: Record<string, string[]> = {
  account: ['create', 'findFirst'],
  auditIp: ['create'],
  auditLog: ['create', 'findMany'],
  member: ['create', 'findUnique', 'update', 'updateMany'],
  rateLimitBucket: ['findUnique', 'upsert'],
  session: ['create', 'delete', 'deleteMany', 'findMany', 'findUnique', 'update'],
  user: ['create', 'findUnique', 'update'],
  channel: ['create', 'deleteMany', 'findMany', 'updateMany'],
  channelMove: ['create', 'findMany'],
  projectWebhook: ['create', 'findUnique', 'updateMany'],
  outbox: ['findMany', 'deleteMany'],
  deliveryToken: ['findMany'],
  draft: ['findUnique', 'findMany', 'create', 'updateMany'],
  project: ['create', 'findMany', 'findUnique', 'update'],
};

type RawCall = { sql: string; values: unknown[] };

function fakeStudio(rows: Array<{ migration_name: string }>) {
  const raw: RawCall[] = [];
  const client: Record<string, unknown> = {
    $disconnect: async () => {},
    $transaction: async () => {
      throw new Error('unused');
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      raw.push({ sql: strings.join('?').replace(/\s+/g, ' ').trim(), values });
      return rows;
    },
  };
  for (const [model, ops] of Object.entries(DELEGATE_OPS)) {
    const delegate: Record<string, unknown> = {};
    for (const op of ops) delegate[op] = async () => null;
    client[model] = delegate;
  }
  return { studio: wrapPrismaClientAsStudioDb(client as never), raw };
}

test('row 1: probe key set is exactly ping and appliedMigrationNames', () => {
  const { studio } = fakeStudio([]);
  assert.deepEqual(Object.keys(getHealthProbeDb(studio)).sort(), [
    'appliedMigrationNames',
    'ping',
  ]);
});

test('row 2: recorded SQL is exactly the two literals with no values', async () => {
  const { studio, raw } = fakeStudio([{ migration_name: 'a' }, { migration_name: 'b' }]);
  const probe = getHealthProbeDb(studio);
  await probe.ping();
  assert.deepEqual(await probe.appliedMigrationNames(), ['a', 'b']);
  assert.deepEqual(raw, [
    { sql: 'SELECT 1', values: [] },
    {
      sql: 'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
      values: [],
    },
  ]);
});
