import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cleanupExpiredSessions } from '../src/server/auth/session-service.ts';
import { getOpsErrorMaintenanceDb, getSessionMaintenanceDb } from '../src/server/db/capability-handles.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';
import { trimOpsErrors } from '../src/server/housekeeping/ops-error-trim.ts';

// Literal date: the sweep compares session.expires against NOW.
const NOW = new Date('2026-06-01T12:00:00.000Z');

type Call = { op: string; args: unknown };

/** Recording fake of studio.session only: findMany returns rows, deleteMany returns deleteCount. */
function fakeDb(rows: Array<{ id: string }> = [], deleteCount = 0) {
  const calls: Call[] = [];
  const session = {
    findMany: async (args: unknown) => {
      calls.push({ op: 'findMany', args });
      return rows;
    },
    deleteMany: async (args: unknown) => {
      calls.push({ op: 'deleteMany', args });
      return { count: deleteCount };
    },
  };
  return { db: { session } as unknown as StudioDb, calls };
}

test('row 1: session handle key set is exactly deleteExpired and findExpired', () => {
  const { db } = fakeDb();
  assert.deepEqual(Object.keys(getSessionMaintenanceDb(db).session).sort(), [
    'deleteExpired',
    'findExpired',
  ]);
});

test('row 2: findExpired queries expires lt now, selects id only, with take and orderBy asc', async () => {
  const { db, calls } = fakeDb([{ id: 'a' }]);
  assert.deepEqual(await getSessionMaintenanceDb(db).session.findExpired(NOW, 10), ['a']);
  assert.deepEqual(calls, [
    {
      op: 'findMany',
      args: {
        where: { expires: { lt: NOW } },
        select: { id: true },
        take: 10,
        orderBy: { expires: 'asc' },
      },
    },
  ]);
});

test('row 3: take clamps to 1..100; NaN and 1.5 throw with no query', async () => {
  const cases: Array<[number, number]> = [
    [0, 1],
    [-1, 1],
    [10, 10],
    [101, 100],
  ];
  for (const [take, expected] of cases) {
    const { db, calls } = fakeDb();
    await getSessionMaintenanceDb(db).session.findExpired(NOW, take);
    assert.equal((calls[0]!.args as { take: number }).take, expected, `take ${take}`);
  }
  for (const bad of [Number.NaN, 1.5]) {
    const { db, calls } = fakeDb();
    await assert.rejects(getSessionMaintenanceDb(db).session.findExpired(NOW, bad));
    assert.equal(calls.length, 0, `take ${bad} must not query`);
  }
});

test('row 4: deleteExpired deletes where id in ids AND expires lt now, and returns the count', async () => {
  const { db, calls } = fakeDb([], 2);
  assert.equal(await getSessionMaintenanceDb(db).session.deleteExpired(['a', 'b'], NOW), 2);
  assert.deepEqual(calls, [
    {
      op: 'deleteMany',
      args: { where: { id: { in: ['a', 'b'] }, expires: { lt: NOW } } },
    },
  ]);
});

test('row 5: empty ids return 0 with no query; exactly 100 ids resolve with one deleteMany; more than 100 ids throws with no query', async () => {
  const { db, calls } = fakeDb();
  const handle = getSessionMaintenanceDb(db).session;
  assert.equal(await handle.deleteExpired([], NOW), 0);
  const exact = fakeDb([], 100);
  const exactIds = Array.from({ length: 100 }, (_, i) => `id${i}`);
  assert.equal(await getSessionMaintenanceDb(exact.db).session.deleteExpired(exactIds, NOW), 100);
  assert.deepEqual(
    exact.calls.map((c) => c.op),
    ['deleteMany'],
  );
  const tooMany = Array.from({ length: 101 }, (_, i) => `id${i}`);
  await assert.rejects(handle.deleteExpired(tooMany, NOW));
  assert.equal(calls.length, 0);
});

test('row 6: cleanupExpiredSessions finds then deletes with the same now; none found means no delete', async () => {
  const found = fakeDb([{ id: 'a' }, { id: 'b' }], 1);
  assert.equal(await cleanupExpiredSessions(found.db, NOW, 100), 1);
  assert.deepEqual(
    found.calls.map((c) => c.op),
    ['findMany', 'deleteMany'],
  );
  assert.deepEqual(found.calls[1]!.args, {
    where: { id: { in: ['a', 'b'] }, expires: { lt: NOW } },
  });

  const none = fakeDb([], 0);
  assert.equal(await cleanupExpiredSessions(none.db, NOW, 100), 0);
  assert.deepEqual(
    none.calls.map((c) => c.op),
    ['findMany'],
  );
});

type OpsCall = { op: string; args: unknown };
type OrderBy = Array<{ at?: 'asc' | 'desc'; id?: 'asc' | 'desc' }>;
type OpsFindArgs = { orderBy: OrderBy; skip?: number; take: number; select: { id: true } };
type OpsDeleteArgs = { where: { id: { in: string[] } } };
type OpsRow = { id: string; at: Date };

// Every delegate narrowDelegates binds (wrapPrismaClientAsStudioDb), plus the opsError delegate under test.
const CLIENT_OPS: Record<string, string[]> = {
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

function opsErrorDb(opsError: Record<string, (args: unknown) => unknown>): StudioDb {
  const client: Record<string, unknown> = {
    opsError,
    $disconnect: async () => {},
    $transaction: async () => {
      throw new Error('unused');
    },
  };
  for (const [model, ops] of Object.entries(CLIENT_OPS)) {
    client[model] = Object.fromEntries(ops.map((op) => [op, async () => null]));
  }
  return wrapPrismaClientAsStudioDb(client as never);
}

/** Recording fake of the opsError delegate: findMany returns `found`, deleteMany returns `deleteCount`. */
function recordingOps(found: Array<{ id: string }> = [], deleteCount = 0) {
  const calls: OpsCall[] = [];
  const opsError = {
    findMany: async (args: unknown) => {
      calls.push({ op: 'findMany', args });
      return found;
    },
    deleteMany: async (args: unknown) => {
      calls.push({ op: 'deleteMany', args });
      return { count: deleteCount };
    },
  };
  return { db: opsErrorDb(opsError), calls };
}

function compareRows(a: OpsRow, b: OpsRow, orderBy: OrderBy): number {
  for (const clause of orderBy) {
    const byAt = clause.at !== undefined;
    const raw = byAt ? a.at.getTime() - b.at.getTime() : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    const dir = byAt ? clause.at : clause.id;
    if (raw !== 0) return dir === 'asc' ? raw : -raw;
  }
  return 0;
}

/** Stateful fake: findMany applies the args' orderBy, skip and take; deleteMany removes by id. */
function statefulOps(rows: OpsRow[]) {
  const store = [...rows];
  const calls: OpsCall[] = [];
  const opsError = {
    findMany: async (args: unknown) => {
      calls.push({ op: 'findMany', args });
      const { orderBy, skip = 0, take } = args as OpsFindArgs;
      const sorted = [...store].sort((a, b) => compareRows(a, b, orderBy));
      return sorted.slice(skip, skip + take).map((row) => ({ id: row.id }));
    },
    deleteMany: async (args: unknown) => {
      calls.push({ op: 'deleteMany', args });
      const ids = new Set((args as OpsDeleteArgs).where.id.in);
      const before = store.length;
      for (let i = store.length - 1; i >= 0; i--) {
        if (ids.has(store[i]!.id)) store.splice(i, 1);
      }
      return { count: before - store.length };
    },
  };
  return { db: opsErrorDb(opsError), calls, ids: () => store.map((row) => row.id).sort() };
}

// Literal base: 205 rows, ten rows per second, so each tie group is 10 rows.
const OPS_BASE_MS = Date.parse('2026-06-01T12:00:00.000Z');

test('OpsError row 8: handle key set is exactly trimToNewest', () => {
  const { db } = recordingOps();
  assert.deepEqual(Object.keys(getOpsErrorMaintenanceDb(db)), ['opsError']);
  assert.deepEqual(Object.keys(getOpsErrorMaintenanceDb(db).opsError).sort(), ['trimToNewest']);
});

test('OpsError row 9: findMany orders at desc then id desc, skips 200, takes the batch, selects id only', async () => {
  const { db, calls } = recordingOps();
  await getOpsErrorMaintenanceDb(db).opsError.trimToNewest(10);
  assert.deepEqual(calls[0], {
    op: 'findMany',
    args: {
      orderBy: [{ at: 'desc' }, { id: 'desc' }],
      skip: 200,
      take: 10,
      select: { id: true },
    },
  });
});

test('OpsError row 10: delete targets exactly the found ids and returns the count; none found means no delete', async () => {
  const found = recordingOps([{ id: 'a' }, { id: 'b' }], 1);
  assert.equal(await getOpsErrorMaintenanceDb(found.db).opsError.trimToNewest(500), 1);
  assert.deepEqual(found.calls[1], {
    op: 'deleteMany',
    args: { where: { id: { in: ['a', 'b'] } } },
  });

  const none = recordingOps([], 0);
  assert.equal(await getOpsErrorMaintenanceDb(none.db).opsError.trimToNewest(500), 0);
  assert.deepEqual(
    none.calls.map((c) => c.op),
    ['findMany'],
  );
});

test('OpsError row 11: take clamps to 1..500; NaN and 1.5 throw with no query', async () => {
  const cases: Array<[number, number]> = [
    [0, 1],
    [-1, 1],
    [10, 10],
    [501, 500],
  ];
  for (const [take, expected] of cases) {
    const { db, calls } = recordingOps();
    await getOpsErrorMaintenanceDb(db).opsError.trimToNewest(take);
    assert.equal((calls[0]!.args as { take: number }).take, expected, `take ${take}`);
  }
  for (const bad of [Number.NaN, 1.5]) {
    const { db, calls } = recordingOps();
    await assert.rejects(getOpsErrorMaintenanceDb(db).opsError.trimToNewest(bad));
    assert.equal(calls.length, 0, `take ${bad} must not query`);
  }
});

test('OpsError row 12: 205 rows with tied timestamps leave the 200 newest by id; a rerun deletes nothing', async () => {
  const rows: OpsRow[] = Array.from({ length: 205 }, (_, i) => ({
    id: `op${String(i).padStart(3, '0')}`,
    at: new Date(OPS_BASE_MS + Math.floor(i / 10) * 1000),
  }));
  const state = statefulOps(rows);
  const handle = getOpsErrorMaintenanceDb(state.db).opsError;
  assert.equal(await handle.trimToNewest(500), 5);
  const expected = Array.from({ length: 200 }, (_, i) => `op${String(i + 5).padStart(3, '0')}`);
  assert.deepEqual(state.ids(), expected);
  assert.equal(await handle.trimToNewest(500), 0);
  assert.deepEqual(state.ids(), expected);
});

test('OpsError row 13: trimOpsErrors passes the 500 batch by default', async () => {
  const { db, calls } = recordingOps();
  await trimOpsErrors(getOpsErrorMaintenanceDb(db));
  assert.equal((calls[0]!.args as { take: number }).take, 500);
});
