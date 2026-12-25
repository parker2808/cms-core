import assert from 'node:assert/strict';
import { test } from 'node:test';

import { countChannelHistoryOnTransaction } from '../src/server/db/channel-history-lock.ts';
import { enqueueOutboxOnTransaction } from '../src/server/db/outbox-enqueue.ts';

// S6 P7 unit rows for the enqueue helper and the revision-seed count. A fake transaction records every tagged
// call with its SQL text and values. The real SQL runs only in the TiDB rows (delivery-tidb-integration.test.ts).

type Call = { sql: string; values: unknown[] };

function fakeTx(targets: Array<Record<string, unknown>> = [], historyRows: Array<{ id: string }> = []) {
  const calls: Call[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      calls.push({ sql, values });
      return sql.includes('FROM `ChannelMove`') ? historyRows : targets;
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ sql: strings.join('?'), values });
      return 1;
    },
  };
  return { tx: tx as never, calls };
}

const TARGET_A = { id: 'c-1', projectId: 'p-alpha', channelName: 'production', releaseId: 'rel-2', revision: 3 };
const TARGET_B = { id: 'c-2', projectId: 'p-beta', channelName: 'staging', releaseId: 'rel-2', revision: 7 };

test('S6 P7 enqueue (release.published): picks active latest channels on the release with an enabled webhook, locked FOR UPDATE, and inserts one pending row per target', async () => {
  const { tx, calls } = fakeTx([TARGET_A, TARGET_B]);
  assert.equal(await enqueueOutboxOnTransaction(tx, { event: 'release.published', releaseId: 'rel-2' }), 2);

  const [select, ...inserts] = calls;
  assert.ok(select !== undefined);
  assert.match(select.sql, /FROM `Channel`/);
  assert.match(select.sql, /INNER JOIN `ProjectWebhook`/);
  assert.match(select.sql, /`ProjectWebhook`\.`enabled` = true/);
  assert.match(select.sql, /`Project`\.`status` = /);
  assert.match(select.sql, /`Channel`\.`policy` = /);
  assert.match(select.sql, /`Channel`\.`releaseId` = /);
  assert.match(select.sql, /FOR UPDATE$/);
  assert.deepEqual(select.values, ['active', 'latest', 'rel-2']);

  assert.equal(inserts.length, 2, 'one insert per target, no update or delete');
  for (const insert of inserts) {
    assert.match(insert.sql, /^\s*INSERT INTO `Outbox`/);
    assert.match(insert.sql, /'pending', 0, UTC_TIMESTAMP\(3\), UTC_TIMESTAMP\(3\)/);
    assert.doesNotMatch(insert.sql, /UPDATE|DELETE|SELECT/);
  }
  assert.deepEqual(inserts[0]?.values, ['p-alpha', 'production', 'rel-2', 3, 'release.published']);
  assert.deepEqual(inserts[1]?.values, ['p-beta', 'staging', 'rel-2', 7, 'release.published']);
});

test('S6 P7 enqueue (channel.moved): targets one project and channel name, skips a null release, and carries the row revision', async () => {
  const { tx, calls } = fakeTx([{ ...TARGET_A, revision: 4 }]);
  assert.equal(await enqueueOutboxOnTransaction(tx, { event: 'channel.moved', projectId: 'p-alpha', channelName: 'production' }), 1);

  const [select, insert] = calls;
  assert.match(select?.sql ?? '', /`Channel`\.`projectId` = /);
  assert.match(select?.sql ?? '', /`Channel`\.`name` = /);
  assert.match(select?.sql ?? '', /`Channel`\.`releaseId` IS NOT NULL/);
  assert.match(select?.sql ?? '', /`ProjectWebhook`\.`enabled` = true/);
  assert.match(select?.sql ?? '', /FOR UPDATE$/);
  assert.deepEqual(select?.values, ['p-alpha', 'production']);
  assert.deepEqual(insert?.values, ['p-alpha', 'production', 'rel-2', 4, 'channel.moved']);
});

test('S6 P7 enqueue: no target (no enabled webhook, pinned, null release) inserts nothing and returns 0', async () => {
  const { tx, calls } = fakeTx([]);
  assert.equal(await enqueueOutboxOnTransaction(tx, { event: 'release.published', releaseId: 'rel-9' }), 0);
  assert.equal(calls.length, 1, 'only the locking read ran');
  assert.equal(calls.filter((call) => /INSERT/.test(call.sql)).length, 0);
});

test('S6 P7 revision seed: counts the ChannelMove rows of one name in one project key, each row locked FOR UPDATE', async () => {
  const { tx, calls } = fakeTx([], [{ id: 'm-1' }, { id: 'm-2' }, { id: 'm-3' }]);
  assert.equal(await countChannelHistoryOnTransaction(tx, 'alpha', 'canary'), 3);
  const [only] = calls;
  assert.match(only?.sql ?? '', /FROM `ChannelMove`/);
  assert.match(only?.sql ?? '', /`projectKey` = .*`channelName` = /s);
  assert.match(only?.sql ?? '', /FOR UPDATE$/);
  assert.deepEqual(only?.values, ['alpha', 'canary']);
  assert.equal(calls.length, 1, 'a read only: no insert or update');
});
