import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { deleteExpiredAuditIpRows } from '../src/server/audit/audit-ip-retention.ts';
import { getAuditIpRetentionDb, getRateLimitMaintenanceDb } from '../src/server/db/capability-handles.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';
import { deleteStaleRateLimitBuckets } from '../src/server/ratelimit/rate-limit-bucket.ts';
import { createSandboxLinter, createStudioLintSandbox } from './auth-temp-sandbox.ts';

// Literal dates: NOW minus 90 days is CUTOFF; NOW minus 15 minutes is RL_CUTOFF.
const NOW = new Date('2026-06-01T12:00:00.000Z');
const CUTOFF = new Date('2026-03-03T12:00:00.000Z');
const RL_CUTOFF = new Date('2026-06-01T11:45:00.000Z');

type Call = { model: string; op: string; args: unknown };

const DELEGATE_OPS: Record<string, string[]> = {
  account: ['create', 'findFirst'],
  auditIp: ['create', 'findMany', 'deleteMany'],
  auditLog: ['create', 'findMany'],
  member: ['create', 'findUnique', 'update', 'updateMany'],
  rateLimitBucket: ['deleteMany', 'findMany', 'findUnique', 'upsert'],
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

/**
 * Fake client that records every delegate call. auditIp.findMany/deleteMany and
 * rateLimitBucket.findMany/deleteMany return the given data; other ops return null.
 */
function fakeDb(
  rows: Array<{ auditId: string }> = [],
  deleteCount = 0,
  bucketRows: Array<{ key: string }> = [],
  bucketDeleteCount = 0,
) {
  const calls: Call[] = [];
  const client: Record<string, unknown> = {
    $disconnect: async () => {},
    $transaction: async () => {
      throw new Error('unused');
    },
  };
  for (const [model, ops] of Object.entries(DELEGATE_OPS)) {
    const delegate: Record<string, unknown> = {};
    for (const op of ops) {
      delegate[op] = async (args: unknown) => {
        calls.push({ model, op, args });
        if (model === 'auditIp' && op === 'findMany') return rows;
        if (model === 'auditIp' && op === 'deleteMany') return { count: deleteCount };
        if (model === 'rateLimitBucket' && op === 'findMany') return bucketRows;
        if (model === 'rateLimitBucket' && op === 'deleteMany') return { count: bucketDeleteCount };
        return null;
      };
    }
    client[model] = delegate;
  }
  return { db: wrapPrismaClientAsStudioDb(client as never), calls };
}

test('row 1: AuditIp handle key set is exactly deleteExpired and findExpired', () => {
  const { db } = fakeDb();
  assert.deepEqual(Object.keys(getAuditIpRetentionDb(db).auditIp).sort(), [
    'deleteExpired',
    'findExpired',
  ]);
});

test('row 2: findExpired queries lt cutoff, selects id only, with take and orderBy asc', async () => {
  const { db, calls } = fakeDb([{ auditId: 'a' }]);
  await getAuditIpRetentionDb(db).auditIp.findExpired(NOW, 10);
  assert.deepEqual(calls, [
    {
      model: 'auditIp',
      op: 'findMany',
      args: {
        where: { at: { lt: CUTOFF } },
        select: { auditId: true },
        take: 10,
        orderBy: { at: 'asc' },
      },
    },
  ]);
});

test('row 3: take clamps to 1..500 and non-integers (NaN, 1.5) throw with no query', async () => {
  const cases: Array<[number, number]> = [
    [0, 1],
    [-1, 1],
    [10, 10],
    [501, 500],
  ];
  for (const [take, expected] of cases) {
    const { db, calls } = fakeDb();
    await getAuditIpRetentionDb(db).auditIp.findExpired(NOW, take);
    assert.equal((calls[0]!.args as { take: number }).take, expected, `take ${take}`);
  }
  for (const bad of [Number.NaN, 1.5]) {
    const { db, calls } = fakeDb();
    await assert.rejects(getAuditIpRetentionDb(db).auditIp.findExpired(NOW, bad));
    assert.equal(calls.length, 0, `take ${bad} must not query`);
  }
});

test('row 4: deleteExpired deletes where id in ids AND lt cutoff and returns the count', async () => {
  const { db, calls } = fakeDb([], 2);
  assert.equal(await getAuditIpRetentionDb(db).auditIp.deleteExpired(['a', 'b'], NOW), 2);
  assert.deepEqual(calls, [
    {
      model: 'auditIp',
      op: 'deleteMany',
      args: { where: { auditId: { in: ['a', 'b'] }, at: { lt: CUTOFF } } },
    },
  ]);
});

test('row 5: empty ids return 0 with no query; more than 500 ids throws with no query', async () => {
  const { db, calls } = fakeDb();
  const handle = getAuditIpRetentionDb(db).auditIp;
  assert.equal(await handle.deleteExpired([], NOW), 0);
  const tooMany = Array.from({ length: 501 }, (_, i) => `id${i}`);
  await assert.rejects(handle.deleteExpired(tooMany, NOW));
  assert.equal(calls.length, 0);
});

test('row 6: consumer finds then deletes with the same now; nothing found means no delete', async () => {
  const found = fakeDb([{ auditId: 'a' }, { auditId: 'b' }], 2);
  assert.equal(await deleteExpiredAuditIpRows(getAuditIpRetentionDb(found.db), NOW), 2);
  assert.deepEqual(
    found.calls.map((c) => c.op),
    ['findMany', 'deleteMany'],
  );
  assert.deepEqual(found.calls[1]!.args, {
    where: { auditId: { in: ['a', 'b'] }, at: { lt: CUTOFF } },
  });

  const none = fakeDb([], 0);
  assert.equal(await deleteExpiredAuditIpRows(getAuditIpRetentionDb(none.db), NOW), 0);
  assert.deepEqual(
    none.calls.map((c) => c.op),
    ['findMany'],
  );
});

test('J2b row 1: rateLimitBucket handle key set is exactly deleteExpired and findExpired', () => {
  const { db } = fakeDb();
  assert.deepEqual(Object.keys(getRateLimitMaintenanceDb(db).rateLimitBucket).sort(), [
    'deleteExpired',
    'findExpired',
  ]);
});

test('J2b row 2: findExpired queries windowStart lt cutoff, selects key only, with take and orderBy asc', async () => {
  const { db, calls } = fakeDb([], 0, [{ key: 'k' }]);
  await getRateLimitMaintenanceDb(db).rateLimitBucket.findExpired(NOW, 10);
  assert.deepEqual(calls, [
    {
      model: 'rateLimitBucket',
      op: 'findMany',
      args: {
        where: { windowStart: { lt: RL_CUTOFF } },
        select: { key: true },
        take: 10,
        orderBy: { windowStart: 'asc' },
      },
    },
  ]);
});

test('J2b row 3: take clamps to 1..500 and non-integers (NaN, 1.5) throw with no query', async () => {
  const cases: Array<[number, number]> = [
    [0, 1],
    [-1, 1],
    [10, 10],
    [501, 500],
  ];
  for (const [take, expected] of cases) {
    const { db, calls } = fakeDb();
    await getRateLimitMaintenanceDb(db).rateLimitBucket.findExpired(NOW, take);
    assert.equal((calls[0]!.args as { take: number }).take, expected, `take ${take}`);
  }
  for (const bad of [Number.NaN, 1.5]) {
    const { db, calls } = fakeDb();
    await assert.rejects(getRateLimitMaintenanceDb(db).rateLimitBucket.findExpired(NOW, bad));
    assert.equal(calls.length, 0, `take ${bad} must not query`);
  }
});

test('J2b row 4: deleteExpired deletes where key in keys AND windowStart lt cutoff and returns the count', async () => {
  const { db, calls } = fakeDb([], 0, [], 1);
  assert.equal(await getRateLimitMaintenanceDb(db).rateLimitBucket.deleteExpired(['a', 'b'], NOW), 1);
  assert.deepEqual(calls, [
    {
      model: 'rateLimitBucket',
      op: 'deleteMany',
      args: { where: { key: { in: ['a', 'b'] }, windowStart: { lt: RL_CUTOFF } } },
    },
  ]);
});

test('J2b row 5: empty keys return 0 with no query; more than 500 keys throws with no query', async () => {
  const { db, calls } = fakeDb();
  const handle = getRateLimitMaintenanceDb(db).rateLimitBucket;
  assert.equal(await handle.deleteExpired([], NOW), 0);
  const tooMany = Array.from({ length: 501 }, (_, i) => `key${i}`);
  await assert.rejects(handle.deleteExpired(tooMany, NOW));
  assert.equal(calls.length, 0);
});

test('J2b row 5: exactly 500 keys resolve the count with one deleteMany', async () => {
  const { db, calls } = fakeDb([], 0, [], 500);
  const keys = Array.from({ length: 500 }, (_, i) => `key${i}`);
  assert.equal(await getRateLimitMaintenanceDb(db).rateLimitBucket.deleteExpired(keys, NOW), 500);
  assert.deepEqual(
    calls.map((c) => c.op),
    ['deleteMany'],
  );
});

test('J2b row 6: consumer finds then deletes with the same now; nothing found means no delete', async () => {
  const found = fakeDb([], 0, [{ key: 'a' }, { key: 'b' }], 1);
  assert.equal(await deleteStaleRateLimitBuckets(getRateLimitMaintenanceDb(found.db), NOW), 1);
  assert.deepEqual(
    found.calls.map((c) => c.op),
    ['findMany', 'deleteMany'],
  );
  assert.deepEqual(found.calls[1]!.args, {
    where: { key: { in: ['a', 'b'] }, windowStart: { lt: RL_CUTOFF } },
  });

  const sized = fakeDb([], 0, [{ key: 'a' }], 1);
  await deleteStaleRateLimitBuckets(getRateLimitMaintenanceDb(sized.db), NOW, 10);
  assert.equal((sized.calls[0]!.args as { take: number }).take, 10);

  const none = fakeDb([], 0, [], 0);
  assert.equal(await deleteStaleRateLimitBuckets(getRateLimitMaintenanceDb(none.db), NOW), 0);
  assert.deepEqual(
    none.calls.map((c) => c.op),
    ['findMany'],
  );
});

// Lint rows 7-9 run the real eslint.config.mjs in a sandbox copy.
const sandbox = createStudioLintSandbox();
after(() => sandbox.cleanup());
const linter = await createSandboxLinter(sandbox);
const HANDLE_FILE = 'src/server/db/capability-handles.ts';
const probe = (body: string) =>
  `export async function probe(client: unknown): Promise<void> {\n  ${body}\n}\n`;

test('row 7: the allowed auditIp.deleteMany and rateLimitBucket.deleteMany lint clean in capability-handles.ts', async () => {
  for (const body of [
    "await client.auditIp.deleteMany({ where: { auditId: 'x' } });",
    "await client.rateLimitBucket.deleteMany({ where: { key: 'x' } });",
  ]) {
    const result = await linter.lintText(probe(body), HANDLE_FILE);
    assert.equal(result.status, 0, `${body}\n${result.output}`);
  }
});

const RED_IN_HANDLE_FILE: Array<[string, string, RegExp]> = [
  [
    'auditLog.deleteMany',
    "await client.auditLog.deleteMany({ where: { id: 'x' } });",
    /no-restricted-syntax/,
  ],
  [
    'auditIp.update',
    "await client.auditIp.update({ where: { auditId: 'x' }, data: {} });",
    /no-restricted-syntax/,
  ],
  [
    'rateLimitBucket.upsert',
    "await client.rateLimitBucket.upsert({ where: { key: 'k' }, create: {}, update: {} });",
    /no-restricted-syntax/,
  ],
  [
    'bracket call',
    "await client['auditIp']['deleteMany']({ where: { auditId: 'x' } });",
    /no-restricted-syntax/,
  ],
  [
    'rateLimitBucket.update',
    "await client.rateLimitBucket.update({ where: { key: 'k' }, data: {} });",
    /no-restricted-syntax/,
  ],
  [
    'rateLimitBucket bracket deleteMany',
    "await client['rateLimitBucket']['deleteMany']({ where: { key: 'k' } });",
    /no-restricted-syntax/,
  ],
  ['$queryRaw', 'await client.$queryRaw`select 1`;', /no-restricted-syntax/],
  ['console', 'console.log(client);', /no-console/],
  ['Reflect', "Reflect.get(client, 'auditIp');", /no-restricted-syntax/],
];

for (const [id, body, ruleId] of RED_IN_HANDLE_FILE) {
  test(`row 8: lint is red in capability-handles.ts for ${id}`, async () => {
    const result = await linter.lintText(probe(body), HANDLE_FILE);
    assert.notEqual(result.status, 0, `${id} must fail lint\n${result.output}`);
    assert.match(result.output, ruleId);
  });
}

test('row 9: auditIp.deleteMany and rateLimitBucket.deleteMany in another db/ file still fail lint', async () => {
  for (const body of [
    "await client.auditIp.deleteMany({ where: { auditId: 'x' } });",
    "await client.rateLimitBucket.deleteMany({ where: { key: 'x' } });",
  ]) {
    const result = await linter.lintText(probe(body), 'src/server/db/p.ts');
    assert.notEqual(result.status, 0, `${body}\n${result.output}`);
    assert.match(result.output, /no-restricted-syntax/);
  }
});
