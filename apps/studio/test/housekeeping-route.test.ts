import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import * as route from '../app/api/cron/housekeeping/route.ts';
import { auditIpCutoff, rateLimitCutoff } from '../src/server/db/retention-policy.ts';
import { getSharedStudioDb, setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';

const { GET } = route;
const PATH = 'https://studio.example/api/cron/housekeeping';
const SECRET = 'housekeeping-route-test-secret';
const DB_URL = 'mysql://housekeeping-route-test/studio';
const SENTINEL = 'SENTINEL-HOUSEKEEPING-ROUTE-ERROR-TEXT';
const AUTH = { authorization: `Bearer ${SECRET}` };
const ENV_KEYS = ['CRON_SECRET', 'DATABASE_URL'] as const;
const SAVED = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]])) as Record<string, string | undefined>;

// Every delegate the wrap narrows or the handles read through the raw client (same map as housekeeping-run.test.ts).
const DELEGATE_OPS: Record<string, string[]> = {
  account: ['create', 'findFirst'],
  auditIp: ['create', 'findMany', 'deleteMany'],
  auditLog: ['create', 'findMany'],
  member: ['create', 'findUnique', 'update', 'updateMany'],
  opsError: ['findMany', 'deleteMany'],
  outbox: ['findMany', 'deleteMany'],
  rateLimitBucket: ['findMany', 'deleteMany', 'findUnique', 'upsert'],
  session: ['create', 'delete', 'deleteMany', 'findMany', 'findUnique', 'update'],
  user: ['create', 'findUnique', 'update'],
  channel: ['create', 'deleteMany', 'findMany', 'updateMany'],
  channelMove: ['create', 'findMany'],
  projectWebhook: ['create', 'findUnique', 'updateMany'],
  deliveryToken: ['findMany'],
  draft: ['findUnique', 'findMany', 'create', 'updateMany'],
  project: ['create', 'findMany', 'findUnique', 'update'],
};

type Call = { model: string; op: string; args: Record<string, unknown> };

/** Recording fake: findMany returns one row to delete, deleteMany returns the count set per model. */
function recordingDb() {
  const calls: Call[] = [];
  const counts: Record<string, number> = { session: 1, auditIp: 2, rateLimitBucket: 3, opsError: 4, outbox: 5 };
  const failDeleteOn = new Set<string>();
  const client: Record<string, unknown> = {
    $disconnect: async () => {},
    $transaction: async () => {
      throw new Error('unused');
    },
  };
  for (const [model, ops] of Object.entries(DELEGATE_OPS)) {
    client[model] = Object.fromEntries(
      ops.map((op) => [
        op,
        async (args: Record<string, unknown>) => {
          calls.push({ model, op, args });
          if (op === 'findMany') return [{ id: 'row-1', auditId: 'row-1', key: 'row-1' }];
          if (failDeleteOn.has(model)) throw new Error(SENTINEL);
          return { count: counts[model] ?? 0 };
        },
      ]),
    );
  }
  const db = wrapPrismaClientAsStudioDb(client as never) as StudioDb;
  return { db, calls, counts, failDeleteOn };
}

type Fake = ReturnType<typeof recordingDb>;

const deleteModels = (calls: Call[]) => calls.filter((c) => c.op === 'deleteMany').map((c) => c.model);
const deleteCall = (calls: Call[], model: string) => calls.find((c) => c.op === 'deleteMany' && c.model === model)!;
/** Date values in a deleteMany where clause: the expiry or cutoff bounds. */
const cutoffs = (call: Call): Date[] =>
  Object.values(call.args.where as Record<string, Record<string, unknown>>).flatMap((cond) =>
    Object.values(cond).filter((v): v is Date => v instanceof Date),
  );

function setEnv(databaseUrl: string | undefined, fake?: Fake) {
  process.env.CRON_SECRET = SECRET;
  if (databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = databaseUrl;
  setSharedStudioDbForTests(fake?.db, fake ? DB_URL : undefined);
}

async function call(init: RequestInit, url = PATH) {
  const res = await GET(new Request(url, init));
  const text = await res.text();
  return { status: res.status, cache: res.headers.get('cache-control'), text, body: JSON.parse(text) as unknown };
}

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  setSharedStudioDbForTests(undefined);
});

test('housekeeping route exports only runtime nodejs, dynamic force-dynamic and GET', () => {
  assert.deepEqual(Object.keys(route).sort(), ['GET', 'dynamic', 'runtime']);
  assert.equal(route.runtime, 'nodejs');
  assert.equal(route.dynamic, 'force-dynamic');
  assert.equal(typeof route.GET, 'function');
});

test('401 without a valid Bearer header: no-store, and no db built, queried or swapped even with a valid other DATABASE_URL', async () => {
  const fake = recordingDb();
  // A valid URL different from the seeded one: a build before auth would succeed (createDb does not connect) and replace the shared handle.
  setEnv('mysql://housekeeping-route-unused/studio', fake);
  for (const init of [{}, { headers: { authorization: 'Bearer wrong-secret-value-0000' } }]) {
    const r = await call(init);
    assert.equal(r.status, 401);
    assert.equal(r.cache, 'no-store');
    assert.deepEqual(r.body, { error: { code: 'UNAUTHORIZED' } });
  }
  assert.equal(fake.calls.length, 0);
  // Still the seeded handle for the seeded URL: a swapped singleton would give a new handle here.
  assert.equal(getSharedStudioDb(DB_URL), fake.db);
});

test('401 when the secret is only in the query string or a cookie', async () => {
  const fake = recordingDb();
  setEnv(DB_URL, fake);
  const query = await call({}, `${PATH}?authorization=Bearer%20${SECRET}`);
  const cookie = await call({ headers: { cookie: `authorization=Bearer ${SECRET}` } });
  for (const r of [query, cookie]) {
    assert.equal(r.status, 401);
    assert.equal(r.cache, 'no-store');
  }
  assert.equal(fake.calls.length, 0);
});

test('200 on a valid Bearer: no-store, all four deletes once in order, counts returned, one shared now', async () => {
  const fake = recordingDb();
  setEnv(DB_URL, fake);
  const t0 = Date.now();
  const r = await call({ headers: AUTH });
  const t1 = Date.now();
  assert.equal(r.status, 200);
  assert.equal(r.cache, 'no-store');
  assert.deepEqual(r.body, { ok: true, deleted: { sessions: 1, auditIp: 2, rateLimit: 3, opsError: 4, outbox: 5 } });
  assert.deepEqual(deleteModels(fake.calls), ['session', 'auditIp', 'rateLimitBucket', 'opsError', 'outbox']);
  assert.ok(!r.text.includes(SECRET));

  const [sessionNow] = cutoffs(deleteCall(fake.calls, 'session'));
  assert.ok(sessionNow!.getTime() >= t0 && sessionNow!.getTime() <= t1);
  assert.equal(cutoffs(deleteCall(fake.calls, 'auditIp'))[0]!.getTime(), auditIpCutoff(sessionNow!).getTime());
  assert.equal(cutoffs(deleteCall(fake.calls, 'rateLimitBucket'))[0]!.getTime(), rateLimitCutoff(sessionNow!).getTime());
});

test('second valid run deletes nothing: zero counts, still 200 and no-store', async () => {
  const fake = recordingDb();
  setEnv(DB_URL, fake);
  await call({ headers: AUTH });
  for (const k of Object.keys(fake.counts)) fake.counts[k] = 0;
  const r = await call({ headers: AUTH });
  assert.equal(r.status, 200);
  assert.equal(r.cache, 'no-store');
  assert.deepEqual(r.body, { ok: true, deleted: { sessions: 0, auditIp: 0, rateLimit: 0, opsError: 0, outbox: 0 } });
});

test('valid Bearer with a missing or invalid DATABASE_URL: 500 {ok:false}, no-store, URL text absent', async () => {
  for (const url of [undefined, `not-a-url-${SENTINEL}`]) {
    setEnv(url);
    const r = await call({ headers: AUTH });
    assert.equal(r.status, 500);
    assert.equal(r.cache, 'no-store');
    assert.deepEqual(r.body, { ok: false });
    assert.ok(!r.text.includes(SENTINEL));
  }
});

test('one failing delete: all four tasks still run, that key is null, 500 with no-store and no error text', async () => {
  const fake = recordingDb();
  fake.failDeleteOn.add('auditIp');
  setEnv(DB_URL, fake);
  const r = await call({ headers: AUTH });
  assert.equal(r.status, 500);
  assert.equal(r.cache, 'no-store');
  assert.deepEqual(r.body, { ok: false, deleted: { sessions: 1, auditIp: null, rateLimit: 3, opsError: 4, outbox: 5 } });
  assert.deepEqual(deleteModels(fake.calls), ['session', 'auditIp', 'rateLimitBucket', 'opsError', 'outbox']);
  assert.ok(!r.text.includes(SENTINEL));
});

test('HEAD is not exported, but Next maps it to GET, so a HEAD with the Bearer also runs the deletes', async () => {
  const fake = recordingDb();
  setEnv(DB_URL, fake);
  assert.equal('HEAD' in route, false);
  const r = await call({ method: 'HEAD', headers: AUTH });
  assert.equal(r.status, 200);
  assert.equal(r.cache, 'no-store');
  assert.equal(deleteModels(fake.calls).length, 5);
});
