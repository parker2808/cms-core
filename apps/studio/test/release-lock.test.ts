import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import {
  lockAllDraftsOnTransaction,
  lockAllProjectsOnTransaction,
  lockLatestChannelsOnTransaction,
} from '../src/server/db/publish-lock.ts';
import {
  advanceReleaseHeadOnTransaction,
  lockReleaseByIdempotencyKeyOnTransaction,
  lockReleaseByIdOnTransaction,
  lockReleaseHeadOnTransaction,
  lockReleaseItemsOnTransaction,
  readReleaseByIdOnTransaction,
  readReleaseHeadOnTransaction,
  readReleaseItemsOnTransaction,
  readReleasePageOnTransaction,
  readReleaseRecordOnTransaction,
  ReleaseItemsIntegrityError,
} from '../src/server/db/release-lock.ts';
import { createSandboxLinter, createStudioLintSandbox, studioRoot } from './auth-temp-sandbox.ts';

// S5 P5: the release head lock and the publish locking reads. Each helper is a narrow raw-SQL block: tagged
// $queryRaw on `tx` only, and tagged $executeRaw on `tx` only in release-lock.ts (the head insert and update).
// The fake transaction answers a locking read (FOR UPDATE) from the committed rows and any plain read from a
// snapshot, so a helper that dropped FOR UPDATE would return the snapshot and fail these rows.

const RELEASE_FILE = 'src/server/db/release-lock.ts';
const PUBLISH_FILE = 'src/server/db/publish-lock.ts';
const releaseSource = readFileSync(join(studioRoot, RELEASE_FILE), 'utf8');
const publishSource = readFileSync(join(studioRoot, PUBLISH_FILE), 'utf8');

const sandbox = createStudioLintSandbox();
after(() => sandbox.cleanup());
const linter = await createSandboxLinter(sandbox);

const RESTRICTED = /error .*no-restricted-syntax/;

test('row lint: the real release-lock.ts lints clean under its narrow block', async () => {
  const { status, output } = await linter.lintText(releaseSource, RELEASE_FILE);
  assert.equal(status, 0, output);
});

test('row lint: the real publish-lock.ts lints clean under its narrow block', async () => {
  const { status, output } = await linter.lintText(publishSource, PUBLISH_FILE);
  assert.equal(status, 0, output);
});

const RELEASE_RED: Array<[string, string]> = [
  [
    'tagged $executeRawUnsafe on tx',
    'export const m = (tx: { $executeRawUnsafe: (s: TemplateStringsArray) => unknown }) => tx.$executeRawUnsafe`DELETE FROM ReleaseHead`;',
  ],
  [
    'tagged $executeRaw on another handle',
    'export const m = (client: { $executeRaw: (s: TemplateStringsArray) => unknown }) => client.$executeRaw`DELETE FROM ReleaseHead`;',
  ],
  [
    'tagged $queryRaw on another handle',
    'export const m = (client: { $queryRaw: (s: TemplateStringsArray) => unknown }) => client.$queryRaw`SELECT 1`;',
  ],
  [
    'a call inside a tagged interpolation',
    'export const m = (tx: { $executeRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: string) => tx.$executeRaw`UPDATE ReleaseHead SET seq = ${String(x)}`;',
  ],
  [
    'a Prisma.join reference',
    'export const m = () => Prisma.join;',
  ],
  [
    'a value import',
    "import { Prisma } from '../../generated/prisma/client.ts';\nexport const m = () => Prisma;",
  ],
];

for (const [name, line] of RELEASE_RED) {
  test(`row lint red: ${name} fails lint in release-lock.ts`, async () => {
    const { status, output } = await linter.lintText(`${releaseSource}\n${line}\n`, RELEASE_FILE);
    assert.equal(status, 1, output);
    assert.match(output, RESTRICTED);
  });
}

// Publish locks are reads only: a tagged $executeRaw on tx is refused in this file, unlike in release-lock.ts.
const PUBLISH_RED: Array<[string, string]> = [
  [
    'tagged $executeRaw on tx',
    'export const m = (tx: { $executeRaw: (s: TemplateStringsArray) => unknown }) => tx.$executeRaw`DELETE FROM Draft`;',
  ],
  [
    'tagged $queryRaw on another handle',
    'export const m = (client: { $queryRaw: (s: TemplateStringsArray) => unknown }) => client.$queryRaw`SELECT 1`;',
  ],
  [
    'tagged $executeRawUnsafe on tx',
    'export const m = (tx: { $executeRawUnsafe: (s: TemplateStringsArray) => unknown }) => tx.$executeRawUnsafe`DELETE FROM Draft`;',
  ],
];

for (const [name, line] of PUBLISH_RED) {
  test(`row lint red: ${name} fails lint in publish-lock.ts`, async () => {
    const { status, output } = await linter.lintText(`${publishSource}\n${line}\n`, PUBLISH_FILE);
    assert.equal(status, 1, output);
    assert.match(output, RESTRICTED);
  });
}

type Row = Record<string, unknown>;
type Recorded = { kind: 'query' | 'exec'; sql: string; values: unknown[] };

/**
 * Fake transaction handle. `route` answers each tagged read from its SQL text; `exec` answers each tagged write
 * with an affected-row count. Only tagged templates are offered, so string concatenation cannot reach the fake.
 */
function makeTx(route: (sql: string, values: unknown[]) => Row[], exec: (sql: string, values: unknown[]) => number = () => 1) {
  const recorded: Recorded[] = [];
  const tx = {
    $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<Row[]> {
      const sql = strings.join('?').replace(/\s+/g, ' ').trim();
      recorded.push({ kind: 'query', sql, values });
      return Promise.resolve(route(sql, values));
    },
    $executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<number> {
      const sql = strings.join('?').replace(/\s+/g, ' ').trim();
      recorded.push({ kind: 'exec', sql, values });
      return Promise.resolve(exec(sql, values));
    },
  };
  return { tx, recorded };
}

/** A locking read sees the committed rows; a plain read would see the snapshot. */
function lockingOnly(committed: Row[], snapshot: Row[]) {
  return (sql: string) => (sql.includes('FOR UPDATE') ? committed : snapshot);
}

const HEAD_INSERT =
  'INSERT INTO `ReleaseHead` (`id`, `seq`) VALUES (?, 0) ON DUPLICATE KEY UPDATE `id` = `id`';
const HEAD_SELECT = 'SELECT `releaseId`, `seq` FROM `ReleaseHead` WHERE `id` = ? FOR UPDATE';
const HEAD_UPDATE = 'UPDATE `ReleaseHead` SET `releaseId` = ?, `seq` = ? WHERE `id` = ?';
const HEAD_PLAIN_SELECT = 'SELECT `releaseId`, `seq` FROM `ReleaseHead` WHERE `id` = ?';
const ITEMS_SQL =
  'SELECT `ReleaseItem`.`kind`, `ReleaseItem`.`scope`, `ReleaseItem`.`key`, `ReleaseItem`.`blobChecksum`, CAST(`ItemBlob`.`doc` AS CHAR) AS `doc` FROM `ReleaseItem` INNER JOIN `ItemBlob` ON `ItemBlob`.`checksum` = `ReleaseItem`.`blobChecksum` WHERE `ReleaseItem`.`releaseId` = ? ORDER BY `ReleaseItem`.`kind`, `ReleaseItem`.`scope`, `ReleaseItem`.`key` FOR UPDATE';
const RELEASE_BY_ID_SQL =
  'SELECT `id`, `seq`, `checksum`, `idempotencyKey`, `bodyHash`, `itemCount`, `sizeBytes` FROM `Release` WHERE `id` = ? FOR UPDATE';
const RELEASE_BY_KEY_SQL =
  'SELECT `id`, `seq`, `checksum`, `idempotencyKey`, `bodyHash`, `itemCount`, `sizeBytes` FROM `Release` WHERE `idempotencyKey` = ? FOR UPDATE';
const PROJECTS_SQL = 'SELECT `id`, `key`, `status`, `packageVersion` FROM `Project` ORDER BY `id` FOR UPDATE';
const CHANNELS_SQL =
  'SELECT `Project`.`key` AS `projectKey`, `Channel`.`name` AS `channelName`, `Channel`.`releaseId` AS `releaseId` FROM `Channel` INNER JOIN `Project` ON `Project`.`id` = `Channel`.`projectId` WHERE `Project`.`status` = ? AND `Channel`.`policy` = ? ORDER BY `Channel`.`id` FOR UPDATE';
const DRAFTS_SQL =
  'SELECT `id`, `kind`, `scope`, `key`, CAST(`doc` AS CHAR) AS `doc`, `revision` FROM `Draft` ORDER BY `id` FOR UPDATE';
// The plain reads are the locking statements without their FOR UPDATE clause.
const RELEASE_PLAIN_SELECT = RELEASE_BY_ID_SQL.replace(/ FOR UPDATE$/, '');
const ITEMS_PLAIN_SELECT = ITEMS_SQL.replace(/ FOR UPDATE$/, '');
const HEAD_MISMATCH = 'release head: update did not change exactly one row';
const ITEM_MISMATCH = 'release items: row count differs from itemCount';

test('row H1: head lock inserts with ON DUPLICATE KEY UPDATE, then locks the row; no select-then-insert', async () => {
  const { tx, recorded } = makeTx(lockingOnly([{ releaseId: 'rel-1', seq: 4 }], [{ releaseId: 'rel-0', seq: 3 }]));
  const head = await lockReleaseHeadOnTransaction(tx as never);
  assert.deepEqual(
    recorded.map((c) => [c.kind, c.sql, c.values]),
    [
      ['exec', HEAD_INSERT, ['head']],
      ['query', HEAD_SELECT, ['head']],
    ],
  );
  assert.deepEqual(head, { releaseId: 'rel-1', seq: 4 }, 'the locking read, not the snapshot');
});

test('row H2: a head row missing after the insert throws the fixed head message', async () => {
  const { tx } = makeTx(() => []);
  await assert.rejects(lockReleaseHeadOnTransaction(tx as never), (error: unknown) => error instanceof Error && error.message === HEAD_MISMATCH);
});

test('row H3: advanceReleaseHead is one raw UPDATE with releaseId, seq and the head id bound', async () => {
  const { tx, recorded } = makeTx(() => [], () => 1);
  await advanceReleaseHeadOnTransaction(tx as never, 'rel-2', 5);
  assert.deepEqual(recorded.map((c) => [c.kind, c.sql, c.values]), [['exec', HEAD_UPDATE, ['rel-2', 5, 'head']]]);
});

for (const changed of [0, 2]) {
  test(`row H4: ${changed} changed rows for the head update throws the fixed message`, async () => {
    const { tx } = makeTx(() => [], () => changed);
    await assert.rejects(
      advanceReleaseHeadOnTransaction(tx as never, 'rel-2', 5),
      (error: unknown) => error instanceof Error && error.message === HEAD_MISMATCH,
    );
  });
}

test('row R1: release by id is one FOR UPDATE read, id bound, and returns the committed row', async () => {
  const committed = [{ id: 'rel-2', seq: 2, checksum: 'a', idempotencyKey: 'k', bodyHash: 'b', itemCount: 1, sizeBytes: 9 }];
  const { tx, recorded } = makeTx(lockingOnly(committed, []));
  const row = await lockReleaseByIdOnTransaction(tx as never, 'rel-2');
  assert.deepEqual(recorded.map((c) => [c.sql, c.values]), [[RELEASE_BY_ID_SQL, ['rel-2']]]);
  assert.deepEqual(row, committed[0]);
});

test('row R2: release by idempotency key returns null when no release carries the key', async () => {
  const { tx, recorded } = makeTx(lockingOnly([], [{ id: 'rel-old' }]));
  const row = await lockReleaseByIdempotencyKeyOnTransaction(tx as never, 'key-1');
  assert.deepEqual(recorded.map((c) => [c.sql, c.values]), [[RELEASE_BY_KEY_SQL, ['key-1']]]);
  assert.equal(row, null, 'a snapshot row must not answer for a locking read');
});

test('row R3: items are one FOR UPDATE read joined through ReleaseItem, ordered by identity, docs parsed from text', async () => {
  const committed = [
    { kind: 'tokens', scope: 'alpha', key: 'default', blobChecksum: 'c1', doc: '{"schemaVersion":1,"values":{}}' },
    { kind: 'tokens', scope: 'shared', key: 'default', blobChecksum: 'c2', doc: '{"schemaVersion":1,"values":{"x":{"light":"#000"}}}' },
  ];
  const { tx, recorded } = makeTx(lockingOnly(committed, []));
  const items = await lockReleaseItemsOnTransaction(tx as never, 'rel-2', 2);
  assert.deepEqual(recorded.map((c) => [c.sql, c.values]), [[ITEMS_SQL, ['rel-2']]]);
  assert.deepEqual(items.map((item) => item.doc), [
    { schemaVersion: 1, values: {} },
    { schemaVersion: 1, values: { x: { light: '#000' } } },
  ]);
});

test('row R4: an item row count that differs from itemCount throws the fixed message (a blob row is missing)', async () => {
  const committed = [{ kind: 'tokens', scope: 'alpha', key: 'default', blobChecksum: 'c1', doc: '{}' }];
  const { tx } = makeTx(lockingOnly(committed, []));
  await assert.rejects(
    lockReleaseItemsOnTransaction(tx as never, 'rel-2', 2),
    (error: unknown) => error instanceof Error && error.message === ITEM_MISMATCH,
  );
});

test('row P1: all projects, archived included, are one FOR UPDATE read in id order', async () => {
  const committed = [
    { id: 'p1', key: 'alpha', status: 'archived', packageVersion: '0.1.0' },
    { id: 'p2', key: 'beta', status: 'active', packageVersion: null },
  ];
  const { tx, recorded } = makeTx(lockingOnly(committed, []));
  const projects = await lockAllProjectsOnTransaction(tx as never);
  assert.deepEqual(recorded.map((c) => [c.sql, c.values]), [[PROJECTS_SQL, []]]);
  assert.deepEqual(projects, committed, 'the archived project is returned, not filtered out, with its packageVersion');
});

// S5 P9a review: the review reads the head, releases and items with plain snapshot selects. They take no
// lock and insert nothing; a missing head row is the empty head. The fake answers a plain read from the
// snapshot, so a helper that added FOR UPDATE would return the committed row and fail these rows.
test('row H5: the review head read is a plain SELECT (no FOR UPDATE, no insert); a missing row is seq 0', async () => {
  const { tx, recorded } = makeTx(lockingOnly([{ releaseId: 'rel-2', seq: 2 }], []));
  const head = await readReleaseHeadOnTransaction(tx as never);
  assert.deepEqual(head, { releaseId: null, seq: 0 }, 'the snapshot has no head row: the empty head, not the locked row');
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]!.kind, 'query');
  assert.equal(recorded[0]!.sql, HEAD_PLAIN_SELECT);
  assert.ok(recorded.every((c) => /^SELECT\b/.test(c.sql) && !c.sql.includes('FOR UPDATE')), 'a plain SELECT only');

  const present = makeTx(lockingOnly([], [{ releaseId: 'rel-1', seq: 1 }]));
  assert.deepEqual(await readReleaseHeadOnTransaction(present.tx as never), { releaseId: 'rel-1', seq: 1 });
});

test('row R6: the review release and item reads are plain SELECTs with the same join and count check', async () => {
  const snapshotRow = { id: 'rel-1', seq: 1, checksum: 'c', idempotencyKey: 'k', bodyHash: 'b', itemCount: 1, sizeBytes: 9 };
  const { tx, recorded } = makeTx(lockingOnly([{ ...snapshotRow, id: 'rel-locked' }], [snapshotRow]));
  assert.deepEqual(await readReleaseByIdOnTransaction(tx as never, 'rel-1'), snapshotRow);
  const items = [{ kind: 'tokens', scope: 'alpha', key: 'default', blobChecksum: 'c1', doc: '{}' }];
  const itemsTx = makeTx(lockingOnly([], items));
  assert.deepEqual(await readReleaseItemsOnTransaction(itemsTx.tx as never, 'rel-1', 1), [
    { kind: 'tokens', scope: 'alpha', key: 'default', blobChecksum: 'c1', doc: {} },
  ]);
  assert.deepEqual(recorded.map((c) => c.sql), [RELEASE_PLAIN_SELECT]);
  assert.deepEqual(itemsTx.recorded.map((c) => c.sql), [ITEMS_PLAIN_SELECT]);
  assert.ok(
    [...recorded, ...itemsTx.recorded].every((c) => c.kind === 'query' && !c.sql.includes('FOR UPDATE')),
    'no read takes a lock',
  );
  await assert.rejects(
    readReleaseItemsOnTransaction(makeTx(lockingOnly([], items)).tx as never, 'rel-1', 2),
    (error: unknown) => error instanceof ReleaseItemsIntegrityError,
  );
});

// S5 P10: the history reads. Plain SELECTs only: no lock, no insert. The page reads the newest rows first (DESC),
// below the cursor when there is one (`seq <` the cursor), and fetches 21 rows so the service can show 20 and learn
// whether a next page exists. The record read is one row by id, compared exactly by the service.
const RELEASE_RECORD_COLUMNS =
  '`id`, `seq`, `checksum`, `notes`, `minPackage`, `itemCount`, `sizeBytes`, `createdById`, `createdAt`';
const RECORD_BY_ID_SQL = `SELECT ${RELEASE_RECORD_COLUMNS} FROM \`Release\` WHERE \`id\` = ?`;
const PAGE_FIRST_SQL = `SELECT ${RELEASE_RECORD_COLUMNS} FROM \`Release\` ORDER BY \`seq\` DESC LIMIT 21`;
const PAGE_BELOW_SQL = `SELECT ${RELEASE_RECORD_COLUMNS} FROM \`Release\` WHERE \`seq\` < ? ORDER BY \`seq\` DESC LIMIT 21`;

test('row P10a: the first history page is a plain SELECT, newest first, 21 rows, no bound cursor', async () => {
  const rows = [{ id: 'rel-2', seq: 2 }, { id: 'rel-1', seq: 1 }];
  const { tx, recorded } = makeTx(lockingOnly([], rows));
  assert.deepEqual(await readReleasePageOnTransaction(tx as never, null), rows);
  assert.deepEqual(recorded, [{ kind: 'query', sql: PAGE_FIRST_SQL, values: [] }]);
  assert.match(PAGE_FIRST_SQL, /ORDER BY `seq` DESC LIMIT 21$/);
  assert.ok(!recorded[0]!.sql.includes('FOR UPDATE'), 'no lock');
});

test('row P10b: a cursor page reads strictly below the cursor, newest first, 21 rows, the cursor bound', async () => {
  const rows = [{ id: 'rel-4', seq: 4 }];
  const { tx, recorded } = makeTx(lockingOnly([], rows));
  assert.deepEqual(await readReleasePageOnTransaction(tx as never, 5), rows);
  assert.deepEqual(recorded, [{ kind: 'query', sql: PAGE_BELOW_SQL, values: [5] }]);
  assert.match(PAGE_BELOW_SQL, /WHERE `seq` < \? ORDER BY `seq` DESC LIMIT 21$/, 'strictly below, not at or below');
  assert.ok(!recorded[0]!.sql.includes('FOR UPDATE'), 'no lock');
});

test('row P10c: the record read is one plain SELECT by id, bound once, and a missing row is null', async () => {
  const row = { id: 'rel-1', seq: 1, checksum: 'c', notes: null, minPackage: '0.2.0', itemCount: 1, sizeBytes: 9, createdById: 'm-owner', createdAt: new Date(0) };
  const found = makeTx(lockingOnly([], [row]));
  assert.deepEqual(await readReleaseRecordOnTransaction(found.tx as never, 'rel-1'), row);
  assert.deepEqual(found.recorded, [{ kind: 'query', sql: RECORD_BY_ID_SQL, values: ['rel-1'] }]);
  assert.ok(!found.recorded[0]!.sql.includes('FOR UPDATE'), 'no lock');

  const missing = makeTx(lockingOnly([{ id: 'rel-locked', seq: 9 }], []));
  assert.equal(await readReleaseRecordOnTransaction(missing.tx as never, 'rel-9'), null);
  assert.ok(missing.recorded.every((c) => c.kind === 'query' && c.sql.startsWith('SELECT ')), 'a plain SELECT only');
});

test('row P2: latest channels of active projects are one FOR UPDATE read with status and policy bound', async () => {
  const committed = [{ projectKey: 'beta', channelName: 'production', releaseId: null }];
  const { tx, recorded } = makeTx(lockingOnly(committed, []));
  const channels = await lockLatestChannelsOnTransaction(tx as never);
  assert.deepEqual(recorded.map((c) => [c.sql, c.values]), [[CHANNELS_SQL, ['active', 'latest']]]);
  assert.deepEqual(channels, committed);
});

test('row P3: every draft is one FOR UPDATE read in id order, with the doc parsed from CAST text', async () => {
  const committed = [
    { id: 'd1', kind: 'tokens', scope: 'alpha', key: 'default', doc: '{"schemaVersion":1,"values":{}}', revision: 7 },
  ];
  const { tx, recorded } = makeTx(lockingOnly(committed, []));
  const drafts = await lockAllDraftsOnTransaction(tx as never);
  assert.deepEqual(recorded.map((c) => [c.sql, c.values]), [[DRAFTS_SQL, []]]);
  assert.deepEqual(drafts, [{ id: 'd1', kind: 'tokens', scope: 'alpha', key: 'default', doc: { schemaVersion: 1, values: {} }, revision: 7 }]);
});

test('row P4: publish reads never fall back to a plain delegate: the helpers issue only tagged raw calls', async () => {
  const { tx, recorded } = makeTx(lockingOnly([], []));
  await lockAllProjectsOnTransaction(tx as never);
  await lockLatestChannelsOnTransaction(tx as never);
  await lockAllDraftsOnTransaction(tx as never);
  assert.equal(recorded.length, 3);
  assert.ok(recorded.every((c) => c.kind === 'query' && c.sql.includes('FOR UPDATE')));
});

// S5 P5 (P7 routing): a missing blob is a typed error with a stable code, not a message to match on.
test('row R5: a missing blob throws ReleaseItemsIntegrityError with the stable code RELEASE_ITEMS_MISMATCH', async () => {
  const committed = [{ kind: 'tokens', scope: 'alpha', key: 'default', blobChecksum: 'c1', doc: '{}' }];
  const { tx } = makeTx(lockingOnly(committed, []));
  await assert.rejects(lockReleaseItemsOnTransaction(tx as never, 'rel-2', 2), (error: unknown) => {
    assert.ok(error instanceof ReleaseItemsIntegrityError, 'the typed error class');
    assert.equal(error.code, 'RELEASE_ITEMS_MISMATCH');
    assert.equal(error.name, 'ReleaseItemsIntegrityError');
    assert.equal(error.message, ITEM_MISMATCH);
    return true;
  });
});

// S5 P5 (review item 3): an outside import of either lock helper fails the internals ban, as move-latest-rows does.
const OUTSIDE_IMPORTS: Array<[string, string]> = [
  ["import { lockReleaseHeadOnTransaction } from '../db/release-lock.ts';", 'release-lock'],
  ["import { lockAllProjectsOnTransaction } from '../db/publish-lock.ts';", 'publish-lock'],
];
for (const [line, file] of OUTSIDE_IMPORTS) {
  test(`row L7 red: an import of ${file}.ts from src/server/projects/ fails the internals ban`, async () => {
    const { status, output } = await linter.lintText(`${line}\nexport const m = 1;\n`, 'src/server/projects/move-latest.ts');
    assert.equal(status, 1, output);
    assert.match(output, /Import Studio db capability and internal modules only from src\/server\/db\/index\.ts/);
  });
}
