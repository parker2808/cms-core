import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  getAuditIpRetentionDb,
  getOpsErrorRecorderDb,
  getRateLimitMaintenanceDb,
  getRateLimitServiceDb,
} from '../src/server/db/capability-handles.ts';
import { createDb } from '../src/server/db/index.ts';
import {
  readPrismaClientInStudioDbModule,
  wrapPrismaClientAsStudioDb,
} from '../src/server/db/wrap-studio-db.ts';

type Fake = 'client' | 'tx';
type Call = { fake: Fake; model: string; op: string; self: unknown; args?: unknown };
type AnyFn = (...args: unknown[]) => unknown;
type Models = Record<string, Record<string, unknown>>;

/** Every raw fake op call, in order. Cleared by each write-guard test. */
const calls: Call[] = [];

const MODELS = [
  'account', 'auditIp', 'auditLog', 'channel', 'channelMove', 'deliveryToken', 'draft', 'itemBlob', 'member', 'project',
  'projectWebhook', 'rateLimitBucket', 'opsError', 'outbox', 'release', 'releaseItem', 'releaseProjectChecksum', 'session', 'user',
];
const ALL_OPS = [
  'count', 'create', 'createMany', 'delete', 'deleteMany', 'findFirst', 'findMany', 'findUnique', 'update', 'updateMany',
  'upsert',
];

// Literal expectations, sorted. Not derived from the source under test.
const DB_TOP = [
  '$disconnect', '$transaction', 'account', 'auditIp', 'auditLog', 'channel', 'channelMove', 'deliveryToken', 'draft',
  'member', 'outbox', 'project', 'projectWebhook', 'rateLimitBucket', 'session', 'user',
];
const TX_TOP = [
  'account', 'advanceReleaseHead', 'auditIp', 'auditLog', 'channel', 'channelMove', 'countActiveDeliveryTokensForUpdate',
  'countChannelHistoryForUpdate', 'countRecentWebhookTestsForUpdate', 'deliveryToken', 'draft', 'enqueueOutbox', 'itemBlob', 'lockAllDrafts',
  'lockAllProjects', 'lockDeliveryToken', 'lockDraft', 'lockLatestChannels', 'lockOwnerRows', 'lockProject', 'lockProjectWebhook',
  'lockReleaseById', 'lockReleaseByIdempotencyKey', 'lockReleaseHead', 'lockReleaseItems', 'member', 'moveLatestChannels',
  'outbox', 'project', 'projectWebhook',
  'rateLimitBucket', 'readReleaseById', 'readReleaseHead', 'readReleaseItems', 'readReleasePage', 'readReleaseRecord',
  'release', 'releaseItem', 'releaseProjectChecksum', 'removeMemberRows', 'session', 'user',
];
const DB_DELEGATES: Record<string, string[]> = {
  account: ['create', 'findFirst'],
  auditIp: ['create'],
  auditLog: ['create', 'findMany'],
  channel: ['findMany'],
  channelMove: ['findMany'],
  deliveryToken: ['findMany'],
  draft: ['findMany', 'findUnique'],
  member: ['create', 'findUnique', 'update', 'updateMany'],
  // S6 P9: the owner's Outbox list is the only read; every write is a raw statement in db/outbox-claim.ts.
  outbox: ['findMany'],
  project: ['findMany', 'findUnique'],
  // S6 P8: the webhook row is a plain read on the client only; writes and the locking read are on the transaction.
  projectWebhook: ['findUnique'],
  rateLimitBucket: ['findUnique', 'upsert'],
  session: ['create', 'delete', 'deleteMany', 'findMany', 'findUnique', 'update'],
  user: ['create', 'findUnique', 'update'],
};
const TX_DELEGATES: Record<string, string[]> = {
  ...DB_DELEGATES,
  channel: ['create', 'deleteMany', 'findMany', 'updateMany'],
  channelMove: ['create', 'createMany', 'findMany'],
  // S6 P5: create and the pinned revoke updateMany on the transaction only; the revoke's decision row is lockDeliveryToken.
  deliveryToken: ['create', 'findMany', 'updateMany'],
  draft: ['create', 'findMany', 'findUnique', 'updateMany'],
  member: ['create', 'findMany', 'findUnique', 'update', 'updateMany'],
  project: ['create', 'findMany', 'findUnique', 'update'],
  projectWebhook: ['create', 'updateMany'],
  // S5 P5: create-only release rows, createMany for the batches; no update, delete or read delegate.
  itemBlob: ['createMany'],
  release: ['create'],
  releaseItem: ['createMany'],
  releaseProjectChecksum: ['createMany'],
};

function sortedKeys(value: object): string[] {
  return Object.keys(value).sort();
}

function delegateOf(root: object, model: string): object {
  const delegate = (root as Record<string, object | undefined>)[model];
  assert.ok(delegate, `${model} delegate must exist`);
  return delegate;
}

/** Extracted unbound, so a missing .bind() makes `self` wrong and fails the test. */
function opOf(root: object, model: string, op: string): AnyFn {
  const fn = (delegateOf(root, model) as Record<string, unknown>)[op];
  assert.equal(typeof fn, 'function', `${model}.${op} must exist`);
  return fn as AnyFn;
}

/** Fake delegates: every op (including ones the wrapper must hide) returns a tagged call record. */
function makeModels(fake: Fake): Models {
  const models: Models = {};
  for (const model of MODELS) {
    const delegate: Record<string, unknown> = { $parent: { raw: fake, model } };
    for (const op of ALL_OPS) {
      delegate[op] = function (this: unknown, ...argv: unknown[]): Call {
        const call: Call = { fake, model, op, self: this, args: argv[0] };
        calls.push(call);
        return call;
      };
    }
    models[model] = delegate;
  }
  return models;
}

function makeFakeClient() {
  const clientModels = makeModels('client');
  const txModels = makeModels('tx');
  const fakeClient = {
    ...clientModels,
    $disconnect: async () => {},
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(txModels),
  };
  return { fakeClient, clientModels, txModels };
}

function assertCall(
  result: unknown,
  expected: { fake: Fake; model: string; op: string; raw: Models },
) {
  const call = result as Call;
  assert.equal(call.fake, expected.fake, `${expected.model}.${expected.op} fake`);
  assert.equal(call.model, expected.model);
  assert.equal(call.op, expected.op);
  assert.equal(
    call.self,
    expected.raw[expected.model],
    `${expected.model}.${expected.op} must run with its own delegate as this`,
  );
}

function assertSurface(db: object, expectedTop: string[], expectedDelegates: Record<string, string[]>) {
  assert.deepEqual(sortedKeys(db), expectedTop);
  for (const [model, ops] of Object.entries(expectedDelegates)) {
    const delegate = delegateOf(db, model);
    assert.deepEqual(sortedKeys(delegate), ops, `${model} key set`);
    assert.equal('$parent' in delegate, false, `${model} must not expose $parent`);
    assert.equal(Object.getPrototypeOf(delegate), Object.prototype, `${model} must be a plain literal`);
  }
}

test('db and tx expose exactly the allow-listed delegate ops and no $parent', async () => {
  const { fakeClient } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  assertSurface(db, DB_TOP, DB_DELEGATES);
  await db.$transaction(async (tx) => {
    assertSurface(tx, TX_TOP, TX_DELEGATES);
    assert.equal(typeof tx.lockOwnerRows, 'function');
    assert.equal(typeof tx.lockProject, 'function');
    assert.equal(typeof tx.lockDraft, 'function');
    assert.equal(typeof tx.moveLatestChannels, 'function');
    assert.equal(typeof tx.removeMemberRows, 'function');
    for (const name of [
      'lockReleaseHead', 'readReleaseHead', 'readReleaseById', 'readReleaseItems', 'readReleasePage', 'readReleaseRecord',
      'advanceReleaseHead', 'lockReleaseById', 'lockReleaseByIdempotencyKey', 'lockReleaseItems',
      'lockAllProjects', 'lockLatestChannels', 'lockAllDrafts', 'enqueueOutbox', 'countChannelHistoryForUpdate',
    ] as const) {
      assert.equal(typeof tx[name], 'function', name);
    }
  });
  assert.equal('moveLatestChannels' in db, false, 'StudioDb must not expose moveLatestChannels');
});

test('tx.moveLatestChannels runs both locking reads on the transaction handle, never the client (S3 P16b)', async () => {
  const seen: string[] = [];
  const rawQuery = (handle: string) => async (...args: unknown[]) => {
    seen.push(`${handle}:${args.slice(1).join(',')}`);
    return [];
  };
  const fakeClient = {
    ...makeModels('client'),
    $queryRaw: rawQuery('client'),
    $disconnect: async () => {},
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ ...makeModels('tx'), $queryRaw: rawQuery('tx') }),
  };
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const moved = await db.$transaction(async (tx) => tx.moveLatestChannels('rel-1', 'member-a'));
  assert.deepEqual(moved, [], 'no matching rows gives an empty list');
  assert.deepEqual(
    seen,
    ['tx:active', 'tx:active,latest,rel-1'],
    'project lock then channel lock, both on the tx handle, with bound values',
  );
});

test('tx.channelMove.createMany passes checked rows through and refuses every other shape before the raw op (S5 P4)', async () => {
  const { fakeClient, txModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const at = new Date(0);
  const row = {
    projectKey: 'alpha', channelName: 'staging', fromRelease: null, toRelease: 'rel-1',
    reason: 'publish', actorId: 'm1', auditId: 'a1', at,
  };
  await db.$transaction(async (tx) => {
    const ran: unknown = tx.channelMove.createMany({ data: [row] } as never);
    assertCall(ran, { fake: 'tx', model: 'channelMove', op: 'createMany', raw: txModels });
    const args = (ran as Call).args as { data: Array<Record<string, unknown>> };
    assert.deepStrictEqual(args, { data: [row] });
    assert.notEqual(args.data[0], row, 'each row is rebuilt, not passed by reference');

    const withSkip: unknown = tx.channelMove.createMany({ data: [row], skipDuplicates: true } as never);
    assert.deepStrictEqual((withSkip as Call).args, { data: [row], skipDuplicates: true });

    const holed = [row, row];
    delete (holed as Partial<typeof holed>)[0];
    const refused: Array<[unknown, RegExp]> = [
      [undefined, /createMany args must be a plain object$/],
      [[row], /createMany args must be a plain object$/],
      [{ data: row }, /createMany data must be an array$/],
      [{}, /createMany data must be an array$/],
      [{ data: [row], skipDuplicates: 'yes' }, /createMany skipDuplicates must be a boolean$/],
      [{ data: [row], where: {} }, /createMany only accepts data and skipDuplicates: where$/],
      [{ data: [{ ...row, rel: { deleteMany: {} } }] }, /nested write not allowed: rel$/],
      [{ data: [{ ...row, toJSON: () => ({}) }] }, /unsupported value: data\[0\]\.toJSON$/],
      [{ data: [row, 'x'] }, /write data must be a plain object$/],
      [{ data: holed }, /unsupported value: data$/],
      [{ data: Object.setPrototypeOf([row], null) }, /unsupported value: data$/],
    ];
    for (const [bad, pattern] of refused) {
      calls.length = 0;
      assert.throws(() => tx.channelMove.createMany(bad as never), pattern);
      assert.equal(calls.length, 0, 'a refused createMany must not reach the raw op');
    }
  });
});

test('release rows: create and createMany pass checked rows through; Json doc is exempt on itemBlob only (S5 P5)', async () => {
  const { fakeClient, txModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const doc = { schemaVersion: 1, values: { 'builder-accent': { light: '#1d4fb8' } } };
  const blob = { checksum: 'c'.repeat(64), doc, sizeBytes: 60 };
  const item = { releaseId: 'r1', kind: 'tokens', scope: 'shared', key: 'default', blobChecksum: 'c'.repeat(64) };
  const checksum = { releaseId: 'r1', projectKey: 'shared', checksum: 'd'.repeat(64) };
  await db.$transaction(async (tx) => {
    const blobs: unknown = tx.itemBlob.createMany({ data: [blob], skipDuplicates: true } as never);
    assertCall(blobs, { fake: 'tx', model: 'itemBlob', op: 'createMany', raw: txModels });
    assert.deepStrictEqual((blobs as Call).args, { data: [blob], skipDuplicates: true });

    const items: unknown = tx.releaseItem.createMany({ data: [item] } as never);
    assertCall(items, { fake: 'tx', model: 'releaseItem', op: 'createMany', raw: txModels });
    const sums: unknown = tx.releaseProjectChecksum.createMany({ data: [checksum] } as never);
    assertCall(sums, { fake: 'tx', model: 'releaseProjectChecksum', op: 'createMany', raw: txModels });
    const created: unknown = tx.release.create({ data: { id: 'r1', seq: 1, notes: null } } as never);
    assertCall(created, { fake: 'tx', model: 'release', op: 'create', raw: txModels });

    calls.length = 0;
    const refused: Array<[() => unknown, RegExp]> = [
      [() => tx.itemBlob.createMany({ data: [{ ...blob, other: { a: 1 } }] } as never), /nested write not allowed: other$/],
      [() => tx.releaseItem.createMany({ data: [{ ...item, doc }] } as never), /nested write not allowed: doc$/],
      [() => tx.releaseProjectChecksum.createMany({ data: [{ ...checksum, rel: {} }] } as never), /nested write not allowed: rel$/],
      [() => tx.release.create({ data: { seq: { increment: 1 } } } as never), /nested write not allowed: seq$/],
    ];
    for (const [run, pattern] of refused) {
      assert.throws(run, pattern);
    }
    assert.equal(calls.length, 0, 'refused release writes must not reach the raw op');
  });
});

test('tx.lockProject runs its reads on the transaction handle, never on the client (S3 P2b)', async () => {
  const seen: string[] = [];
  const rawQuery = (handle: string) => async (...args: unknown[]) => {
    seen.push(`${handle}:${args.slice(1).join(',')}`);
    return [];
  };
  const fakeClient = {
    ...makeModels('client'),
    $queryRaw: rawQuery('client'),
    $disconnect: async () => {},
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ ...makeModels('tx'), $queryRaw: rawQuery('tx') }),
  };
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const locked = await db.$transaction(async (tx) => tx.lockProject('alpha'));
  assert.equal(locked, null, 'no project row for the key gives null');
  assert.deepEqual(seen, ['tx:alpha'], 'one project read, on the tx handle, with the key');
});

test('every exposed op runs on its own delegate on the matching fake', async () => {
  const { fakeClient, clientModels, txModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  for (const [model, ops] of Object.entries(DB_DELEGATES)) {
    for (const op of ops) {
      const result = opOf(db, model, op)({});
      assertCall(result, { fake: 'client', model, op, raw: clientModels });
    }
  }
  await db.$transaction(async (tx) => {
    for (const [model, ops] of Object.entries(TX_DELEGATES)) {
      for (const op of ops) {
        // draft.updateMany refuses a where that is not pinned (S4 P4), so it gets a pinned one.
        // Every createMany needs a data array (S5 P4, P5); an empty one is valid.
        // deliveryToken.updateMany (S6 P5) refuses any where but the pinned id, projectId and unrevoked row, and any data but revokedAt.
        const args =
          model === 'draft' && op === 'updateMany' ? { where: { id: 'd1', revision: 0 }, data: {} }
          : model === 'deliveryToken' && op === 'updateMany' ? { where: { id: 't1', projectId: 'p1', revokedAt: null }, data: { revokedAt: new Date(0) } }
          : op === 'createMany' ? { data: [] }
          : {};
        const result = opOf(tx, model, op)(args);
        assertCall(result, { fake: 'tx', model, op, raw: txModels });
      }
    }
  });
});

test('real PrismaClient wrapper exposes the same narrowed surface without connecting', () => {
  const db = createDb(
    { url: 'mysql://root@localhost:4000/studio_ci' },
    { createAdapter: () => ({ provider: 'mysql', adapterName: 'stub' }) as never },
  );
  assertSurface(db, DB_TOP, DB_DELEGATES);
  // Positive control: the raw delegate still has $parent, so the absence above is real narrowing.
  const raw = readPrismaClientInStudioDbModule(db);
  assert.notEqual(
    (delegateOf(raw, 'member') as { $parent?: unknown }).$parent,
    undefined,
  );
  // Rejected synchronously before any Prisma call, so no connection is attempted.
  assert.throws(
    () => db.user.update({ where: { id: 'u1' }, data: { member: { delete: true } } } as never),
    /nested write not allowed: member$/,
  );
});

test('capability handles expose only their own key sets and route to the client fake', () => {
  const { fakeClient, clientModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);

  const service = getRateLimitServiceDb(db);
  assert.deepEqual(sortedKeys(service), ['rateLimitBucket']);
  assert.deepEqual(sortedKeys(service.rateLimitBucket), ['findUnique', 'upsert']);
  assertCall(opOf(service, 'rateLimitBucket', 'findUnique')({}), {
    fake: 'client', model: 'rateLimitBucket', op: 'findUnique', raw: clientModels,
  });

  const retention = getAuditIpRetentionDb(db);
  assert.deepEqual(sortedKeys(retention), ['auditIp']);
  assert.deepEqual(sortedKeys(retention.auditIp), ['deleteExpired', 'findExpired']);

  const maintenance = getRateLimitMaintenanceDb(db);
  assert.deepEqual(sortedKeys(maintenance), ['rateLimitBucket']);
  assert.deepEqual(sortedKeys(maintenance.rateLimitBucket), ['deleteExpired', 'findExpired']);
});

test('the integrity recorder is create-only and sends its one create to the client; StudioDb has no opsError (S5 P7)', async () => {
  const { fakeClient, clientModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const recorder = getOpsErrorRecorderDb(db);
  assert.deepEqual(sortedKeys(recorder), ['opsError']);
  assert.deepEqual(sortedKeys(recorder.opsError), ['create']);

  calls.length = 0;
  const row = { id: 'e1', route: 'releases', code: 'RELEASE_INTEGRITY', message: 'release integrity check failed' };
  await recorder.opsError.create(row);
  const [call] = calls;
  assert.ok(call);
  assertCall(call, { fake: 'client', model: 'opsError', op: 'create', raw: clientModels });
  assert.deepEqual(call.args, { data: row });
  assert.equal('opsError' in db, false);
});

const WRITE_OPS: Array<[string, string]> = [
  ['member', 'create'], ['member', 'update'], ['member', 'updateMany'],
  ['user', 'create'], ['user', 'update'],
  ['account', 'create'],
  ['session', 'create'], ['session', 'update'],
  ['auditLog', 'create'],
  ['auditIp', 'create'],
  ['rateLimitBucket', 'upsert'],
];
/** Write ops that exist only on StudioTx (P1): the db surface must not list them. */
const TX_WRITE_OPS: Array<[string, string]> = [
  ['project', 'create'], ['project', 'update'],
  ['channel', 'create'], ['channel', 'deleteMany'], ['channel', 'updateMany'],
  ['channelMove', 'create'],
  ['draft', 'create'],
  ['release', 'create'],
];
// S6 P5: the revoke updateMany is pinned to one unrevoked token of one project and sets only revokedAt to a Date. A
// cross-project, operator or extra field never reaches Prisma.
test('deliveryToken.updateMany runs only when where pins id, projectId and an unrevoked row, and data sets only revokedAt', async () => {
  const { fakeClient, txModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const at = new Date(0);
  await db.$transaction(async (tx) => {
    const args = { where: { id: 't1', projectId: 'p1', revokedAt: null }, data: { revokedAt: at } };
    const ran: unknown = tx.deliveryToken.updateMany(args as never);
    assertCall(ran, { fake: 'tx', model: 'deliveryToken', op: 'updateMany', raw: txModels });
    assert.deepStrictEqual((ran as Call).args, { where: { id: 't1', projectId: 'p1', revokedAt: null }, data: { revokedAt: at } });

    const refused: Array<[unknown, RegExp]> = [
      [{ data: { revokedAt: at } }, /deliveryToken updateMany where must be a plain object$/],
      [{ where: { id: 't1', projectId: 'p1', revokedAt: null } }, /deliveryToken updateMany data must be a plain object$/],
      [{ where: { id: 't1', projectId: 'p1' }, data: { revokedAt: at } }, /must pin id, projectId and an unrevoked row$/],
      [{ where: { projectId: 'p1', revokedAt: null }, data: { revokedAt: at } }, /must pin id, projectId and an unrevoked row$/],
      [{ where: { id: 't1', revokedAt: null }, data: { revokedAt: at } }, /must pin id, projectId and an unrevoked row$/],
      [{ where: { id: 't1', projectId: { not: 'p2' }, revokedAt: null }, data: { revokedAt: at } }, /must pin id, projectId and an unrevoked row$/],
      [{ where: { id: 't1', projectId: 'p1', revokedAt: { not: null } }, data: { revokedAt: at } }, /must pin id, projectId and an unrevoked row$/],
      [{ where: { id: 't1', projectId: 'p1', revokedAt: null, label: 'x' }, data: { revokedAt: at } }, /takes only id, projectId and revokedAt: label$/],
      [{ where: { id: 't1', projectId: 'p1', revokedAt: null }, data: { revokedAt: at, hash: 'x' } }, /only sets revokedAt$/],
      [{ where: { id: 't1', projectId: 'p1', revokedAt: null }, data: { revokedAt: 'now' } }, /only sets revokedAt$/],
      [{ where: { id: 't1', projectId: 'p1', revokedAt: null }, data: {} }, /only sets revokedAt$/],
      [{ where: { id: 't1', projectId: 'p1', revokedAt: null }, data: { revokedAt: at }, take: 1 }, /only accepts where and data: take$/],
    ];
    for (const [value, message] of refused) {
      assert.throws(() => tx.deliveryToken.updateMany(value as never), message);
    }
  });
});

// draft.updateMany is not in the lists above: its `where` pin check runs before the nested check (see the draft tests).
const NESTED = { a: 'x', rel: { deleteMany: {} } };

function assertWritesReject(root: object, ops: Array<[string, string]>) {
  for (const [model, op] of ops) {
    const fn = opOf(root, model, op);
    const cases: unknown[] = op === 'upsert'
      ? [{ where: {}, create: NESTED, update: {} }, { where: {}, create: {}, update: NESTED }]
      : [{ where: {}, data: NESTED }];
    for (const args of cases) {
      calls.length = 0;
      assert.throws(() => fn(args), /nested write not allowed: rel$/, `${model}.${op}`);
      assert.equal(calls.length, 0, `${model}.${op} must not reach the raw op`);
    }
  }
}

test('every write op rejects a nested relation write before the raw op runs', () => {
  const { fakeClient } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  assertWritesReject(db, WRITE_OPS);
});

test('tx write ops reject a nested relation write too', async () => {
  const { fakeClient } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  await db.$transaction(async (tx) => assertWritesReject(tx, [...WRITE_OPS, ...TX_WRITE_OPS]));
});

test('project writes pass an imageHosts array through unchanged; every other nested field still rejects', async () => {
  const { fakeClient, txModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const imageHosts = [{ host: 'cdn.example.test' }];
  await db.$transaction(async (tx) => {
    const created: unknown = tx.project.create({ data: { key: 'alpha', imageHosts } } as never);
    assertCall(created, { fake: 'tx', model: 'project', op: 'create', raw: txModels });
    assert.deepStrictEqual((created as Call).args, { data: { key: 'alpha', imageHosts } });

    const updated: unknown = tx.project.update({ where: { id: 'p1' }, data: { imageHosts: [] } } as never);
    assertCall(updated, { fake: 'tx', model: 'project', op: 'update', raw: txModels });
    assert.deepStrictEqual((updated as Call).args, { where: { id: 'p1' }, data: { imageHosts: [] } });

    calls.length = 0;
    assert.throws(
      () => tx.project.update({ where: { id: 'p1' }, data: { other: [] } } as never),
      /nested write not allowed: other$/,
    );
    assert.equal(calls.length, 0);
    assert.throws(
      () => tx.channel.create({ data: { imageHosts } } as never),
      /nested write not allowed: imageHosts$/,
    );
    assert.equal(calls.length, 0, 'imageHosts is exempt on project only');
  });
});

test('arrays, operator objects, function values and non-object data are rejected', () => {
  const { fakeClient } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const cases: Array<[string, unknown]> = [
    ['nested write not allowed: name$', { name: ['x'] }],
    ['nested write not allowed: name$', { name: { set: 'x' } }],
    ['nested write not allowed: name$', { name: () => 'x' }],
    ['write data must be a plain object$', []],
    ['write data must be a plain object$', null],
    ['write data must be a plain object$', 'x'],
  ];
  for (const [pattern, data] of cases) {
    calls.length = 0;
    assert.throws(
      () => db.member.update({ where: {}, data } as never),
      new RegExp(pattern),
    );
    assert.equal(calls.length, 0);
  }
});

test('scalar, Date, null and undefined field values reach the raw op unchanged', () => {
  const { fakeClient, clientModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const data = { a: 'text', b: 1, c: true, d: 10n, e: new Date(0), f: null, g: undefined };
  const result: unknown = db.user.update({ where: { id: 'u1' }, data } as never);
  assertCall(result, { fake: 'client', model: 'user', op: 'update', raw: clientModels });
  assert.deepStrictEqual((result as Call).args, { where: { id: 'u1' }, data });
});

test('auditLog.create accepts an object in meta only; other fields still reject', () => {
  const { fakeClient, clientModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const meta = { reason: { nested: [1] } };
  const result: unknown = db.auditLog.create({ data: { action: 'x', meta } } as never);
  assertCall(result, { fake: 'client', model: 'auditLog', op: 'create', raw: clientModels });
  assert.deepStrictEqual((result as Call).args, { data: { action: 'x', meta } });
  calls.length = 0;
  assert.throws(
    () => db.auditLog.create({ data: { action: 'x', meta, other: {} } } as never),
    /nested write not allowed: other$/,
  );
  assert.equal(calls.length, 0);
});

test('meta is exempt only for auditLog.create', () => {
  const { fakeClient } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  calls.length = 0;
  assert.throws(
    () => db.member.update({ where: {}, data: { meta: {} } } as never),
    /nested write not allowed: meta$/,
  );
  assert.equal(calls.length, 0);
  calls.length = 0;
  assert.throws(
    () => db.auditIp.create({ data: { meta: {} } } as never),
    /nested write not allowed: meta$/,
  );
  assert.equal(calls.length, 0);
});

test('a function as write args is rejected before the raw op runs', () => {
  const { fakeClient } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  calls.length = 0;
  assert.throws(
    () => db.member.update((() => {}) as never),
    /write data must be a plain object$/,
  );
  assert.equal(calls.length, 0);
});

test('a getter is read once and the raw op receives the checked value', () => {
  const { fakeClient } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  let reads = 0;
  const data = {
    get name() {
      reads += 1;
      return reads === 1 ? 'scalar' : { set: 'x' };
    },
  };
  const result: unknown = db.user.update({ where: { id: 'u1' }, data } as never);
  assert.equal(reads, 1, 'guard must read the getter once');
  assert.equal(((result as Call).args as { data: { name: unknown } }).data.name, 'scalar');
});

test('draft.create passes a Json doc through; any other nested field and doc on other models still reject', async () => {
  const { fakeClient, txModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const doc = { schemaVersion: 1, values: { 'builder-radius': '4px' } };
  const data = { kind: 'tokens', scope: 'shared', key: 'default', doc, checksum: 'c', updatedById: 'u1' };
  await db.$transaction(async (tx) => {
    const created: unknown = tx.draft.create({ data } as never);
    assertCall(created, { fake: 'tx', model: 'draft', op: 'create', raw: txModels });
    assert.deepStrictEqual((created as Call).args, { data });

    calls.length = 0;
    assert.throws(
      () => tx.draft.create({ data: { ...data, other: {} } } as never),
      /nested write not allowed: other$/,
    );
    assert.equal(calls.length, 0);
    assert.throws(
      () => tx.channel.create({ data: { doc } } as never),
      /nested write not allowed: doc$/,
    );
    assert.equal(calls.length, 0, 'doc is exempt on draft only');
  });
});

test('draft.updateMany runs only when where pins id and revision as scalars, and nested data still rejects', async () => {
  const { fakeClient, txModels } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  const doc = { schemaVersion: 1, values: {} };
  await db.$transaction(async (tx) => {
    const args = { where: { id: 'd1', revision: 3 }, data: { doc, revision: 4 } };
    const ran: unknown = tx.draft.updateMany(args as never);
    assertCall(ran, { fake: 'tx', model: 'draft', op: 'updateMany', raw: txModels });
    assert.deepStrictEqual((ran as Call).args, args);

    const refused: Array<[unknown, RegExp]> = [
      [undefined, /write data must be a plain object$/],
      [null, /write data must be a plain object$/],
      [[], /write data must be a plain object$/],
      [{ data: {} }, /draft updateMany where must be a plain object$/],
      [{ where: null, data: {} }, /draft updateMany where must be a plain object$/],
      [{ where: {}, data: {} }, /draft updateMany where must pin id and revision$/],
      [{ where: { id: 'd1' }, data: {} }, /draft updateMany where must pin id and revision$/],
      [{ where: { revision: 3 }, data: {} }, /draft updateMany where must pin id and revision$/],
      [{ where: { id: { in: ['d1', 'd2'] }, revision: 3 }, data: {} }, /must pin id and revision$/],
      [{ where: { id: 'd1', revision: { gt: 0 } }, data: {} }, /must pin id and revision$/],
      [{ where: { id: 'd1', revision: 3.5 }, data: {} }, /must pin id and revision$/],
      [{ where: { id: 'd1', revision: 3 }, data: { rel: { set: 1 } } }, /nested write not allowed: rel$/],
      // A toJSON hook must not survive into the where Prisma gets (S4 P4 review).
      [{ where: { id: 'd1', revision: 3, toJSON: () => ({}) }, data: {} }, /where takes only id and revision: toJSON$/],
      [{ where: { id: 'd1', revision: 3 }, data: {}, toJSON: () => ({ where: {} }) }, /only accepts where and data: toJSON$/],
      [{ where: { id: 'd1', revision: 3 }, data: { toJSON: () => ({}) } }, /nested write not allowed: toJSON$/],
      [{ where: { id: 'd1', revision: 3 }, data: { doc: { toJSON: () => ({}) } } }, /unsupported value: data\.doc\.toJSON$/],
    ];
    for (const [bad, pattern] of refused) {
      calls.length = 0;
      assert.throws(() => tx.draft.updateMany(bad as never), pattern);
      assert.equal(calls.length, 0, 'a refused draft.updateMany must not reach the raw op');
    }
  });
});

test('draft.updateMany reads where once, so a getter cannot swap the pin after the check', async () => {
  const { fakeClient } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  let reads = 0;
  const where = {
    get id() {
      reads += 1;
      return reads === 1 ? 'd1' : { in: ['d1', 'd2'] };
    },
    revision: 3,
  };
  await db.$transaction(async (tx) => {
    const result: unknown = tx.draft.updateMany({ where, data: {} } as never);
    assert.equal(reads, 1, 'the guard must read where.id once');
    assert.deepStrictEqual(((result as Call).args as { where: unknown }).where, { id: 'd1', revision: 3 });
  });
});

test('a toJSON hook on args, where, data or a Json doc is refused before the raw op, on every surface that takes one', async () => {
  const hook = () => ({});
  const hooked = <T extends object>(value: T): T => Object.assign(value, { toJSON: hook });
  const dbCases: Array<[string, string, unknown]> = [
    ['member', 'findUnique', { where: hooked({ id: 'm1' }) }],
    ['member', 'updateMany', { where: hooked({ id: 'm1' }), data: {} }],
    ['member', 'updateMany', hooked({ where: { id: 'm1' }, data: {} })],
    ['member', 'updateMany', { where: { id: 'm1' }, data: hooked({ status: 'x' }) }],
    ['user', 'update', { where: { id: 'u1' }, data: { name: 'x' }, toJSON: hook }],
    ['session', 'deleteMany', { where: hooked({ userId: 'u1' }) }],
    ['session', 'delete', hooked({ where: { id: 's1' } })],
    ['session', 'update', { where: hooked({ id: 's1' }), data: {} }],
    ['project', 'findMany', { where: hooked({ status: 'active' }) }],
    ['rateLimitBucket', 'upsert', { where: hooked({ key: 'k' }), create: {}, update: {} }],
    ['auditLog', 'create', { data: { action: 'x', meta: { toJSON: hook } } }],
  ];
  const txCases: Array<[string, string, unknown]> = [
    ['channel', 'deleteMany', { where: hooked({ projectKey: 'alpha' }) }],
    ['channel', 'updateMany', { where: { projectKey: 'alpha' }, data: hooked({ name: 'x' }) }],
    ['project', 'update', { where: hooked({ id: 'p1' }), data: {} }],
    ['draft', 'create', { data: { kind: 'tokens', doc: { toJSON: hook } } }],
    ['draft', 'updateMany', { where: hooked({ id: 'd1', revision: 0 }), data: {} }],
    ['draft', 'updateMany', { where: { id: 'd1', revision: 0 }, data: {}, toJSON: hook }],
  ];
  const { fakeClient } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  for (const [model, op, args] of dbCases) {
    calls.length = 0;
    assert.throws(() => opOf(db, model, op)(args), /toJSON$/, `${model}.${op}`);
    assert.equal(calls.length, 0, `${model}.${op} must not reach the raw op`);
  }
  await db.$transaction(async (tx) => {
    for (const [model, op, args] of txCases) {
      calls.length = 0;
      assert.throws(() => opOf(tx, model, op)(args), /toJSON$/, `tx ${model}.${op}`);
      assert.equal(calls.length, 0, `tx ${model}.${op} must not reach the raw op`);
    }
  });
});

test('plainCopy refuses array subclasses, prototype-less arrays, arrays with extra own keys or holes, a __proto__ key and Prisma null sentinels', async () => {
  const { fakeClient } = makeFakeClient();
  const db = wrapPrismaClientAsStudioDb(fakeClient as never);
  class Tagged extends Array<string> {}
  // Prisma's DbNull and JsonNull are runtime class instances; a stand-in instance hits the same prototype check.
  class NullSentinel {}
  const holed = ['a', 'b', 'c'];
  delete (holed as Partial<string[]>)[1];
  const holedWithKey = ['x', 'y', 'z'];
  delete (holedWithKey as Partial<string[]>)[1];
  Object.assign(holedWithKey, { foo: 1 });
  const cases: Array<[unknown, RegExp]> = [
    [{ where: { tags: Object.setPrototypeOf(['a'], null) } }, /unsupported value: where\.tags$/],
    [{ where: { tags: Tagged.from(['a']) } }, /unsupported value: where\.tags$/],
    [{ where: { tags: Object.assign(['a'], { toJSON: () => ({}) }) } }, /unsupported value: where\.tags$/],
    [{ where: { tags: holed } }, /unsupported value: where\.tags$/],
    // A hole plus an extra own key keeps Object.keys().length equal to length; only the key-order check catches it.
    [{ where: { tags: holedWithKey } }, /unsupported value: where\.tags$/],
    [{ where: JSON.parse('{"__proto__": {"x": 1}}') }, /unsupported value: where\.__proto__$/],
    [{ where: { key: new NullSentinel() } }, /unsupported value: where\.key$/],
  ];
  for (const [args, pattern] of cases) {
    calls.length = 0;
    assert.throws(() => db.project.findMany(args as never), pattern);
    assert.equal(calls.length, 0, 'a refused read must not reach the raw op');
  }
  await db.$transaction(async (tx) => {
    calls.length = 0;
    assert.throws(
      () => tx.draft.updateMany(JSON.parse('{"where": {"id": "d1", "revision": 0, "__proto__": {}}, "data": {}}') as never),
      /draft updateMany where takes only id and revision: __proto__$/,
    );
    assert.equal(calls.length, 0);
    calls.length = 0;
    assert.throws(
      () => tx.draft.create({ data: { kind: 'tokens', doc: new NullSentinel() } } as never),
      /unsupported value: data\.doc$/,
    );
    assert.equal(calls.length, 0);
  });
});
