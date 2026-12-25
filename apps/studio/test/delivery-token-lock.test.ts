import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  countActiveDeliveryTokensOnTransaction,
  lockDeliveryTokenOnTransaction,
} from '../src/server/db/delivery-token-lock.ts';

// S6 P5 unit rows for the two locking reads behind the token cap and the revoke decision (Revision 1 R1.2 item 4).
// A fake transaction records each tagged call with its SQL text and values. The real locking behaviour runs only in
// the TiDB race rows (delivery-tidb-integration.test.ts, S6 P5 section).

type Call = { sql: string; values: unknown[] };

function fakeTx(rows: unknown[]) {
  const calls: Call[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ sql: strings.join('?'), values });
      return rows;
    },
  };
  return { tx: tx as never, calls };
}

test('S6 P5 cap count: one locking read of the unrevoked rows of one project, FOR UPDATE, counted in code, no write', async () => {
  const { tx, calls } = fakeTx([{ id: 'dt-1' }, { id: 'dt-2' }, { id: 'dt-3' }]);
  assert.equal(await countActiveDeliveryTokensOnTransaction(tx, 'p-alpha'), 3);

  assert.equal(calls.length, 1, 'only the locking read ran');
  const [only] = calls;
  assert.ok(only !== undefined);
  assert.match(only.sql, /FROM `DeliveryToken`/);
  assert.match(only.sql, /`projectId` = \?/);
  assert.match(only.sql, /`revokedAt` IS NULL/);
  assert.match(only.sql, /FOR UPDATE$/);
  assert.doesNotMatch(only.sql, /INSERT|DELETE|\bSET\b/);
  assert.deepEqual(only.values, ['p-alpha']);
});

test('S6 P5 revoke lock: one locking read of one token by id and project, FOR UPDATE; a row returns its id and revokedAt, no row returns null', async () => {
  const stamp = new Date('2026-12-25T01:00:00.000Z');

  const live = fakeTx([{ id: 'dt-1', revokedAt: null }]);
  assert.deepEqual(await lockDeliveryTokenOnTransaction(live.tx, 'p-alpha', 'dt-1'), { id: 'dt-1', revokedAt: null });
  assert.equal(live.calls.length, 1, 'only the locking read ran');
  const [read] = live.calls;
  assert.ok(read !== undefined);
  assert.match(read.sql, /FROM `DeliveryToken`/);
  assert.match(read.sql, /`id` = \?/);
  assert.match(read.sql, /`projectId` = \?/);
  assert.match(read.sql, /FOR UPDATE$/);
  assert.doesNotMatch(read.sql, /INSERT|DELETE|\bSET\b/);
  assert.deepEqual(read.values, ['dt-1', 'p-alpha']);

  const revoked = fakeTx([{ id: 'dt-1', revokedAt: stamp }]);
  assert.deepEqual(await lockDeliveryTokenOnTransaction(revoked.tx, 'p-alpha', 'dt-1'), { id: 'dt-1', revokedAt: stamp });

  const elsewhere = fakeTx([]);
  assert.equal(await lockDeliveryTokenOnTransaction(elsewhere.tx, 'p-beta', 'dt-1'), null, 'another project id reads no row');
});
