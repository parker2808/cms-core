import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import * as healthRoute from '../app/api/health/route.ts';
import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';

const DB_URL = 'mysql://studio-health-route/studio';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const ENV_KEYS = ['DATABASE_URL', 'VERCEL_GIT_COMMIT_SHA'] as const;
const APPLIED = [
  '20261210000000_s2d_auth_ops_initial',
  '20261223000000_s3b_project_channel',
  '20261224000000_s4_draft',
  '20261225000000_s5_release',
  '20261226000000_s6_delivery',
];
const EXPECTED_SQL = [
  'SELECT 1',
  'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
];

// Delegate ops that wrapPrismaClientAsStudioDb binds; the health route never calls them.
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

type Behaviour = {
  ping?: () => Promise<unknown>;
  migrations?: () => Promise<unknown>;
};

function fakeStudio(behaviour: Behaviour = {}) {
  const sql: string[] = [];
  const client: Record<string, unknown> = {
    $disconnect: async () => {},
    $transaction: async () => {
      throw new Error('unused');
    },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const text = strings.join('?').replace(/\s+/g, ' ').trim();
      sql.push(text);
      if (text === 'SELECT 1') return behaviour.ping ? behaviour.ping() : [{ '1': 1 }];
      return behaviour.migrations
        ? behaviour.migrations()
        : APPLIED.map((migration_name) => ({ migration_name }));
    },
  };
  for (const [model, ops] of Object.entries(DELEGATE_OPS)) {
    const delegate: Record<string, unknown> = {};
    for (const op of ops) delegate[op] = async () => null;
    client[model] = delegate;
  }
  return { studio: wrapPrismaClientAsStudioDb(client as never), sql };
}

const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function setEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>>) {
  const env = process.env as Record<string, string | undefined>;
  for (const key of ENV_KEYS) {
    const value = key in values ? values[key] : undefined;
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
}

afterEach(() => {
  setSharedStudioDbForTests(undefined);
  const env = process.env as Record<string, string | undefined>;
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete env[key];
    else env[key] = saved[key];
  }
});

test('route exports runtime nodejs and dynamic force-dynamic', () => {
  assert.equal(healthRoute.runtime, 'nodejs');
  assert.equal(healthRoute.dynamic, 'force-dynamic');
  assert.deepEqual(Object.keys(healthRoute).sort(), ['GET', 'dynamic', 'runtime']);
});

test('all ok: exact 200 body, no-store, no set-cookie, two fixed queries only', async () => {
  const { studio, sql } = fakeStudio();
  setEnv({ DATABASE_URL: DB_URL, VERCEL_GIT_COMMIT_SHA: SHA });
  setSharedStudioDbForTests(studio, DB_URL);
  const res = await healthRoute.GET();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, version: '0123456', db: 'ok', migrations: 'ok' });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('set-cookie'), null);
  assert.deepEqual(sql, EXPECTED_SQL);
});

test('padded DATABASE_URL (spaces and trailing newline) is trimmed: 200', async () => {
  const { studio, sql } = fakeStudio();
  setEnv({ DATABASE_URL: `  ${DB_URL}\n`, VERCEL_GIT_COMMIT_SHA: SHA });
  setSharedStudioDbForTests(studio, DB_URL);
  const res = await healthRoute.GET();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, version: '0123456', db: 'ok', migrations: 'ok' });
  assert.deepEqual(sql, EXPECTED_SQL);
});

test('unset DATABASE_URL: 503 with db error and no URL text', async () => {
  setEnv({ VERCEL_GIT_COMMIT_SHA: SHA });
  setSharedStudioDbForTests(undefined);
  const res = await healthRoute.GET();
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { ok: false, version: '0123456', db: 'error', migrations: 'unknown' });
});

test('invalid DATABASE_URL: 503 and the URL text is absent from the body', async () => {
  setEnv({ DATABASE_URL: 'not-a-url SENTINEL-health-route-url', VERCEL_GIT_COMMIT_SHA: SHA });
  setSharedStudioDbForTests(undefined);
  const res = await healthRoute.GET();
  const text = await res.text();
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(text.includes('SENTINEL-health-route-url'), false);
  assert.deepEqual(JSON.parse(text), { ok: false, version: '0123456', db: 'error', migrations: 'unknown' });
});

test('ping rejection: 503 db error and the sentinel is absent from the body', async () => {
  const { studio, sql } = fakeStudio({ ping: () => Promise.reject(new Error('SENTINEL-route-ping')) });
  setEnv({ DATABASE_URL: DB_URL, VERCEL_GIT_COMMIT_SHA: SHA });
  setSharedStudioDbForTests(studio, DB_URL);
  const res = await healthRoute.GET();
  const text = await res.text();
  assert.equal(res.status, 503);
  assert.equal(text.includes('SENTINEL-route-ping'), false);
  assert.deepEqual(JSON.parse(text), { ok: false, version: '0123456', db: 'error', migrations: 'unknown' });
  assert.deepEqual(sql, ['SELECT 1']);
});

test('expected migration not finished: 503 with migrations pending', async () => {
  const { studio } = fakeStudio({ migrations: async () => [] });
  setEnv({ DATABASE_URL: DB_URL, VERCEL_GIT_COMMIT_SHA: SHA });
  setSharedStudioDbForTests(studio, DB_URL);
  const res = await healthRoute.GET();
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { ok: false, version: '0123456', db: 'ok', migrations: 'pending' });
});
