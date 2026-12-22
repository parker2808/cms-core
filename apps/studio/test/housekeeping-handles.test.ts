import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cleanupExpiredSessions } from '../src/server/auth/session-service.ts';
import { getSessionMaintenanceDb } from '../src/server/db/capability-handles.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';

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
