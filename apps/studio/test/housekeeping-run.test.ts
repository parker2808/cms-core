import assert from 'node:assert/strict';
import { test } from 'node:test';

import { auditIpCutoff, rateLimitCutoff } from '../src/server/db/retention-policy.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';
import {
  buildHousekeepingTasks,
  HOUSEKEEPING_KEYS,
  type HousekeepingKey,
  type HousekeepingTasks,
  runHousekeeping,
} from '../src/server/housekeeping/run-housekeeping.ts';

const NOW = new Date('2026-06-01T12:00:00.000Z');
const SENTINEL = 'SENTINEL-HOUSEKEEPING-ERROR-TEXT';

type Call = { model: string; op: string; args: Record<string, unknown> };

// Every delegate the wrap narrows or the handles read through the raw client.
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

/** Recording fake: findMany returns the rows given for its model, deleteMany returns the count given. */
function recordingDb(
  findRows: Partial<Record<string, unknown[]>>,
  deleteCounts: Partial<Record<string, number>>,
) {
  const calls: Call[] = [];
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
          if (op === 'findMany') return findRows[model] ?? [];
          return { count: deleteCounts[model] ?? 0 };
        },
      ]),
    );
  }
  return {
    db: wrapPrismaClientAsStudioDb(client as never) as StudioDb,
    calls,
  };
}

test('row 5: the four tasks run once each with one now, the default caps, and exact counts', async () => {
  const { db, calls } = recordingDb(
    {
      session: [{ id: 's1' }],
      auditIp: [{ auditId: 'a1' }, { auditId: 'a2' }],
      rateLimitBucket: [{ key: 'k1' }, { key: 'k2' }, { key: 'k3' }],
      opsError: [{ id: 'o1' }, { id: 'o2' }, { id: 'o3' }, { id: 'o4' }],
      outbox: [{ id: 'ob-1' }],
    },
    { session: 1, auditIp: 2, rateLimitBucket: 3, opsError: 4, outbox: 5 },
  );
  const tasks = buildHousekeepingTasks(db, NOW);
  assert.deepEqual(Object.keys(tasks).sort(), [...HOUSEKEEPING_KEYS].sort());

  const result = await runHousekeeping(tasks);
  assert.deepEqual(result, {
    ok: true,
    deleted: { sessions: 1, auditIp: 2, rateLimit: 3, opsError: 4, outbox: 5 },
  });
  assert.deepEqual(
    calls.map((c) => `${c.model}.${c.op}`),
    [
      'session.findMany',
      'session.deleteMany',
      'auditIp.findMany',
      'auditIp.deleteMany',
      'rateLimitBucket.findMany',
      'rateLimitBucket.deleteMany',
      'opsError.findMany',
      'opsError.deleteMany',
      'outbox.findMany',
      'outbox.deleteMany',
    ],
  );
  assert.deepEqual(
    calls.filter((c) => c.op === 'findMany').map((c) => c.args.take),
    [100, 500, 500, 500, 500],
  );
  assert.deepEqual(calls[0]!.args.where, { expires: { lt: NOW } });
  assert.deepEqual(calls[2]!.args.where, { at: { lt: auditIpCutoff(NOW) } });
  assert.deepEqual(calls[4]!.args.where, { windowStart: { lt: rateLimitCutoff(NOW) } });
});

test('row 5b: an empty run reports zero for each table with ok true', async () => {
  const { db, calls } = recordingDb({}, {});
  const result = await runHousekeeping(buildHousekeepingTasks(db, NOW));
  assert.deepEqual(result, {
    ok: true,
    deleted: { sessions: 0, auditIp: 0, rateLimit: 0, opsError: 0, outbox: 0 },
  });
  assert.equal(calls.filter((c) => c.op === 'deleteMany').length, 0);
});

type FailMode = 'reject' | 'throw';

/** Four fake tasks; `failing` rejects (or throws synchronously) with SENTINEL, the others resolve with 1..4. */
function fakeTasks(failing: HousekeepingKey[], mode: FailMode, called: string[]): HousekeepingTasks {
  return Object.fromEntries(
    HOUSEKEEPING_KEYS.map((key, index) => [
      key,
      () => {
        called.push(key);
        if (failing.includes(key)) {
          if (mode === 'throw') throw new Error(SENTINEL);
          return Promise.reject(new Error(SENTINEL));
        }
        return Promise.resolve(index + 1);
      },
    ]),
  ) as HousekeepingTasks;
}

for (const mode of ['reject', 'throw'] as const) {
  test(`row 6 (${mode}): each task failing in turn leaves the other three to run and report, with no error text`, async () => {
    for (const failing of HOUSEKEEPING_KEYS) {
      const called: string[] = [];
      const result = await runHousekeeping(fakeTasks([failing], mode, called));
      assert.deepEqual(called, [...HOUSEKEEPING_KEYS], `all four run when ${failing} ${mode}s`);
      assert.equal(result.ok, false);
      assert.equal(result.deleted[failing], null);
      for (const [index, key] of HOUSEKEEPING_KEYS.entries()) {
        if (key !== failing) assert.equal(result.deleted[key], index + 1, key);
      }
      assert.equal(JSON.stringify(result).includes(SENTINEL), false);
    }
  });
}

test('row 6b: every task failing gives four nulls, ok false, and still runs all four', async () => {
  const called: string[] = [];
  const result = await runHousekeeping(fakeTasks([...HOUSEKEEPING_KEYS], 'reject', called));
  assert.deepEqual(called, [...HOUSEKEEPING_KEYS]);
  assert.deepEqual(result, {
    ok: false,
    deleted: { sessions: null, auditIp: null, rateLimit: null, opsError: null, outbox: null },
  });
  assert.equal(JSON.stringify(result).includes(SENTINEL), false);
});

test('row 6c: a throwing handle getter fails only its own task', async () => {
  const db = { session: { findMany: async () => [] } } as unknown as StudioDb;
  assert.deepEqual(await runHousekeeping(buildHousekeepingTasks(db, NOW)), {
    ok: false,
    deleted: { sessions: 0, auditIp: null, rateLimit: null, opsError: null, outbox: null },
  });
});
