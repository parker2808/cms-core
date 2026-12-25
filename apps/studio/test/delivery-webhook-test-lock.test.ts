import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  countRecentWebhookTestsOnTransaction,
  WEBHOOK_TEST_AUDIT_ACTION,
} from '../src/server/db/webhook-test-lock.ts';

// S6 P8 (review P2 of dd184e5): SQL shape of the test-send limit's locking read. The fake transaction records each
// tagged call; it has no other method, so any write or other read would throw. No database is used.

type Call = { sql: string; values: unknown[] };

function fakeTx(rows: Array<{ id: string }>) {
  const calls: Call[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ sql: strings.join('?').replace(/\s+/g, ' ').trim(), values });
      return rows;
    },
  };
  return { tx: tx as never, calls };
}

const SINCE = new Date(Date.UTC(2026, 11, 25, 10, 0, 0));

test('the test-send count is one locking read of AuditLog by project, action and a strict window, limited to one row', async () => {
  const { tx, calls } = fakeTx([]);
  assert.equal(await countRecentWebhookTestsOnTransaction(tx, 'p-alpha', SINCE), 0);
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.ok(call);
  assert.equal(
    call.sql,
    'SELECT `id` FROM `AuditLog` WHERE `projectId` = ? AND `action` = ? AND `at` > ? LIMIT 1 FOR UPDATE',
  );
  assert.deepEqual(call.values, ['p-alpha', WEBHOOK_TEST_AUDIT_ACTION, SINCE]);
});

test('a row inside the window counts as one, and the action is the test-send audit action', async () => {
  const { tx } = fakeTx([{ id: 'a-1' }]);
  assert.equal(await countRecentWebhookTestsOnTransaction(tx, 'p-alpha', SINCE), 1);
  assert.equal(WEBHOOK_TEST_AUDIT_ACTION, 'delivery.webhook.test');
});

test('the helper writes nothing: its only statement is a SELECT', async () => {
  const { tx, calls } = fakeTx([]);
  await countRecentWebhookTestsOnTransaction(tx, 'p-alpha', SINCE);
  for (const call of calls) {
    // FOR UPDATE is a locking clause on the SELECT, not a write: only a leading write keyword counts.
    assert.match(call.sql, /^SELECT /);
    assert.doesNotMatch(call.sql, /\b(INSERT|DELETE)\b/);
  }
});
