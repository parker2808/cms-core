import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  claimOutboxRowOnTransaction,
  failExhaustedLeasesOnTransaction,
  findOutboxCandidatesOnTransaction,
  finishOutboxRowOnTransaction,
  type OutboxRow,
  readOutboxSendTargetOnTransaction,
} from '../src/server/db/outbox-claim.ts';

// S6 P9 (design section 6, Revision 1 R1.2 item 5): the drain's statements, checked on a recording fake transaction.
// These rows pin the shapes the real TiDB rows (O4 to O6, delivery-tidb-integration.test.ts) depend on: the claim
// predicate, the claim token on every finish, the database clock, and the locking order of the stale decision.
// The fake answers by table name; the decision logic is the code under test.

type Recorded = { sql: string; values: unknown[] };

type FakeTx = Parameters<typeof claimOutboxRowOnTransaction>[0] & { recorded: Recorded[] };

const LIMITS = { maxAttempts: 8, leaseSeconds: 60 };

function recordingTx(answer: { query: (sql: string) => unknown[]; execute: (sql: string) => number }): FakeTx {
  const recorded: Recorded[] = [];
  const fake = {
    recorded,
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      recorded.push({ sql, values });
      return answer.query(sql);
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      recorded.push({ sql, values });
      return answer.execute(sql);
    },
  };
  // The fake answers only the raw calls the statements make; the cast is the test's, not the module's.
  return fake as unknown as FakeTx;
}

function row(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    id: 'ob-sql-1',
    projectId: 'p-sql',
    channelName: 'production',
    releaseId: 'rel-sql',
    channelRevision: 2,
    event: 'release.published',
    attempts: 0,
    ...overrides,
  };
}

const NOW = new Date('2026-12-25T00:00:00.000Z');

type Fixture = {
  project?: { id: string; key: string } | null;
  channel?: { revision: number | bigint; releaseId: string | null } | null;
  webhook?: Record<string, unknown> | null;
  release?: { seq: number | bigint } | null;
  now?: Date;
};

function webhookRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    url: 'https://hooks.example.test/sql',
    enabled: true,
    secretCipher: 'cipher-current',
    keyVer: 1,
    previousSecretCipher: null,
    previousKeyVer: null,
    previousExpiresAt: null,
    ...overrides,
  };
}

/** Answers the decision's reads by table, as the database would for the fixture. */
function decisionTx(fixture: Fixture): FakeTx {
  return recordingTx({
    query: (sql) => {
      if (sql.includes('FROM `Project`')) {
        return fixture.project === null ? [] : [fixture.project ?? { id: 'p-sql', key: 'sql-project' }];
      }
      if (sql.includes('FROM `Channel`')) {
        return fixture.channel === null ? [] : [fixture.channel ?? { revision: 2, releaseId: 'rel-sql' }];
      }
      if (sql.includes('FROM `ProjectWebhook`')) {
        if (fixture.webhook === null) return [];
        return [fixture.webhook ?? webhookRow()];
      }
      if (sql.includes('FROM `Release`')) {
        return fixture.release === null ? [] : [fixture.release ?? { seq: 7 }];
      }
      if (sql.includes('UTC_TIMESTAMP(3) AS')) return [{ now: fixture.now ?? NOW }];
      return [];
    },
    execute: () => 0,
  });
}

test('S6 P9 SQL: the send decision locks Project, then Channel, then ProjectWebhook, and reads Release plainly', async () => {
  const tx = decisionTx({});
  await readOutboxSendTargetOnTransaction(tx, row());

  const statements = tx.recorded.map((entry) => entry.sql);
  const project = statements.findIndex((sql) => sql.includes('FROM `Project`'));
  const channel = statements.findIndex((sql) => sql.includes('FROM `Channel`'));
  const webhook = statements.findIndex((sql) => sql.includes('FROM `ProjectWebhook`'));
  const release = statements.findIndex((sql) => sql.includes('FROM `Release`'));
  assert.ok(project >= 0 && channel > project && webhook > channel, 'project, channel, webhook in the publish order');
  assert.ok(statements[project]?.includes('FOR UPDATE'), 'Project is locked');
  assert.ok(statements[channel]?.includes('FOR UPDATE'), 'Channel is locked');
  assert.ok(statements[webhook]?.includes('FOR UPDATE'), 'ProjectWebhook is locked');
  assert.ok(release > webhook && !statements[release]?.includes('FOR UPDATE'), 'Release is an immutable plain read');
});

const STALE_CASES: Array<[string, Fixture]> = [
  ['the project is gone', { project: null }],
  ['the channel is gone', { channel: null }],
  ['the channel moved on (revision)', { channel: { revision: 3, releaseId: 'rel-sql' } }],
  ['the channel moved on (release)', { channel: { revision: 2, releaseId: 'rel-other' } }],
  ['the channel was unpinned', { channel: { revision: 2, releaseId: null } }],
  ['the webhook is gone', { webhook: null }],
  ['the webhook is disabled', { webhook: webhookRow({ enabled: false }) }],
  ['the release row is gone', { release: null }],
];

for (const [name, fixture] of STALE_CASES) {
  test(`S6 P9 SQL: the decision is stale when ${name}`, async () => {
    const decision = await readOutboxSendTargetOnTransaction(decisionTx(fixture), row());
    assert.deepEqual(decision, { kind: 'stale' });
  });
}

test('S6 P9 SQL: a revision compare uses the number, so a bigint from the driver still matches', async () => {
  const decision = await readOutboxSendTargetOnTransaction(
    decisionTx({ channel: { revision: BigInt(2), releaseId: 'rel-sql' } }),
    row(),
  );
  assert.equal(decision.kind, 'send');
});

test('S6 P9 SQL: the previous secret is chosen only while its window is open (database clock)', async () => {
  const previous = (expiresAt: Date) =>
    webhookRow({ previousSecretCipher: 'cipher-previous', previousKeyVer: 1, previousExpiresAt: expiresAt });

  const open = await readOutboxSendTargetOnTransaction(
    decisionTx({ webhook: previous(new Date(NOW.getTime() + 1000)) }),
    row(),
  );
  assert.ok(open.kind === 'send');
  assert.equal(open.cipher, 'cipher-previous', 'open window: the previous cipher signs');

  const atEdge = await readOutboxSendTargetOnTransaction(decisionTx({ webhook: previous(NOW) }), row());
  assert.ok(atEdge.kind === 'send');
  assert.equal(atEdge.cipher, 'cipher-current', 'an expiry equal to now is closed');

  const closed = await readOutboxSendTargetOnTransaction(
    decisionTx({ webhook: previous(new Date(NOW.getTime() - 1000)) }),
    row(),
  );
  assert.ok(closed.kind === 'send');
  assert.equal(closed.cipher, 'cipher-current', 'closed window: the current cipher signs');
  assert.equal(closed.keyVer, 1);
});

test('S6 P9 SQL: a send decision carries the project key, the release sequence and the row pointer', async () => {
  const decision = await readOutboxSendTargetOnTransaction(
    decisionTx({ release: { seq: BigInt(12) } }),
    row({ event: 'channel.moved' }),
  );
  assert.deepEqual(decision, {
    kind: 'send',
    projectId: 'p-sql',
    projectKey: 'sql-project',
    channelName: 'production',
    event: 'channel.moved',
    releaseSeq: 12,
    channelRevision: 2,
    url: 'https://hooks.example.test/sql',
    cipher: 'cipher-current',
    keyVer: 1,
  });
});

test('S6 P9 SQL: a claim is one counted UPDATE with the due or expired-lease predicate and the attempts bound', async () => {
  const tx = recordingTx({ execute: () => 1, query: () => [{ attempts: BigInt(3) }] });
  const attempts = await claimOutboxRowOnTransaction(tx, 'ob-sql-1', 'token-sql-1', LIMITS);

  assert.equal(attempts, 3, 'the attempts after this claim, read back by its token');
  const update = tx.recorded[0];
  assert.ok(update);
  assert.ok(update.sql.startsWith('\n    UPDATE `Outbox`'), 'the claim is an UPDATE');
  assert.ok(update.sql.includes("`status` = 'pending' AND `nextAttemptAt` <= UTC_TIMESTAMP(3)"), 'due pending rows');
  assert.ok(update.sql.includes("`status` = 'sending' AND `lockedUntil` < UTC_TIMESTAMP(3)"), 'expired leases');
  assert.ok(update.sql.includes('`attempts` < '), 'a row past the attempts bound is not claimed');
  assert.ok(update.sql.includes('DATE_ADD(UTC_TIMESTAMP(3), INTERVAL '), 'the lease uses the database clock');
  assert.ok(update.values.includes('token-sql-1') && update.values.includes('ob-sql-1'));
  assert.ok(update.values.includes(8) && update.values.includes(60), 'the caller supplies the limits');
  assert.equal(tx.recorded.length, 2, 'one UPDATE and one read back by the token');
});

test('S6 P9 SQL: a claim that changes no row is a lost claim and reads nothing back', async () => {
  const tx = recordingTx({ execute: () => 0, query: () => [{ attempts: 1 }] });
  assert.equal(await claimOutboxRowOnTransaction(tx, 'ob-sql-1', 'token-sql-1', LIMITS), null);
  assert.equal(tx.recorded.length, 1);
});

test('S6 P9 SQL: a finish is guarded by the claim token and the sending status, and reports whether it changed the row', async () => {
  const applied = recordingTx({ execute: () => 1, query: () => [] });
  assert.equal(await finishOutboxRowOnTransaction(applied, 'ob-sql-1', 'token-sql-1', { kind: 'sent' }), true);
  const sent = applied.recorded[0]?.sql ?? '';
  assert.ok(sent.includes('`claimToken` = ') && sent.includes("`status` = 'sending'"), 'the finish names the claim');

  const lost = recordingTx({ execute: () => 0, query: () => [] });
  const retry = { kind: 'retry' as const, delaySeconds: 60, code: 'timeout' };
  assert.equal(await finishOutboxRowOnTransaction(lost, 'ob-sql-1', 'token-sql-1', retry), false);
});

test('S6 P9 SQL: every finish kind names the claim token and needs the sending status', async () => {
  const kinds = [
    { kind: 'sent' },
    { kind: 'stale' },
    { kind: 'retry', delaySeconds: 300, code: 'http_500' },
    { kind: 'failed', code: 'http_500' },
    { kind: 'release', delaySeconds: 300, code: 'key_unavailable' },
  ] as const;
  for (const finish of kinds) {
    const tx = recordingTx({ execute: () => 1, query: () => [] });
    await finishOutboxRowOnTransaction(tx, 'ob-sql-1', 'token-sql-1', finish);
    const sql = tx.recorded[0]?.sql ?? '';
    assert.ok(sql.includes('`claimToken` = '), `${finish.kind} is guarded`);
    assert.ok(sql.includes("`status` = 'sending'"), `${finish.kind} needs sending`);
  }
});

test('S6 P9 SQL: a retry sets the next attempt from the database clock plus the delay', async () => {
  const tx = recordingTx({ execute: () => 1, query: () => [] });
  await finishOutboxRowOnTransaction(tx, 'ob-sql-1', 'token-sql-1', {
    kind: 'retry',
    delaySeconds: 1800,
    code: 'timeout',
  });
  const entry = tx.recorded[0];
  assert.ok(entry?.sql.includes('DATE_ADD(UTC_TIMESTAMP(3), INTERVAL '));
  assert.ok(entry?.values.includes(1800));
  assert.ok(entry?.values.includes('timeout'));
});

test('S6 P9 SQL: a release gives the attempt back and only from a sending row that has one', async () => {
  const tx = recordingTx({ execute: () => 1, query: () => [] });
  await finishOutboxRowOnTransaction(tx, 'ob-sql-1', 'token-sql-1', {
    kind: 'release',
    delaySeconds: 300,
    code: 'key_unavailable',
  });
  const entry = tx.recorded[0];
  const sql = entry?.sql ?? '';
  assert.ok(sql.includes('`attempts` = `attempts` - 1'));
  assert.ok(sql.includes('`attempts` >= 1'));
  assert.ok(sql.includes('`nextAttemptAt` = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL '), 'the row waits on the database clock');
  assert.ok(entry?.values.includes(300), 'the wait is the release delay');
});

test('S6 P9 SQL: an expired lease after the last attempt is failed, never claimed again', async () => {
  const tx = recordingTx({ execute: () => 2, query: () => [] });
  assert.equal(await failExhaustedLeasesOnTransaction(tx, 8), 2);
  const sql = tx.recorded[0]?.sql ?? '';
  assert.ok(sql.includes("`status` = 'failed'"));
  assert.ok(sql.includes("'lease_expired'"));
  assert.ok(sql.includes('`attempts` >= '));
  assert.ok(sql.includes('`lockedUntil` < UTC_TIMESTAMP(3)'));
});

test('S6 P9 SQL: candidates are due rows under the attempts bound, at most the limit, and take no lock', async () => {
  const tx = recordingTx({
    execute: () => 0,
    query: () => [
      {
        id: 'ob-1',
        projectId: 'p-sql',
        channelName: 'production',
        releaseId: 'rel-sql',
        channelRevision: BigInt(2),
        event: 'channel.moved',
        attempts: BigInt(1),
      },
    ],
  });
  const rows = await findOutboxCandidatesOnTransaction(tx, 5, 8);
  assert.deepEqual(rows, [
    { id: 'ob-1', projectId: 'p-sql', channelName: 'production', releaseId: 'rel-sql', channelRevision: 2, event: 'channel.moved', attempts: 1 },
  ]);
  const entry = tx.recorded[0];
  assert.ok(entry?.sql.includes('FOR UPDATE') === false, 'a candidate read takes no lock');
  assert.ok(entry?.values.includes(5) && entry.values.includes(8));
});
