import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { moveLatestRowsOnTransaction } from '../src/server/db/move-latest-rows.ts';
import { createSandboxLinter, createStudioLintSandbox, studioRoot } from './auth-temp-sandbox.ts';

const HELPER_FILE = 'src/server/db/move-latest-rows.ts';
const realSource = readFileSync(join(studioRoot, HELPER_FILE), 'utf8');

const sandbox = createStudioLintSandbox();
after(() => sandbox.cleanup());
const linter = await createSandboxLinter(sandbox);

const RESTRICTED = /error .*no-restricted-syntax/;

test('row lint: the real move-latest-rows.ts lints clean under the narrow block', async () => {
  const { status, output } = await linter.lintText(realSource, HELPER_FILE);
  assert.equal(status, 0, output);
});

// S5 P4: tagged $executeRaw is allowed on `tx` only. Every other raw form, the Unsafe forms included, stays red.
for (const [name, line] of [
  [
    'tagged $executeRawUnsafe on tx',
    'export const m = (tx: { $executeRawUnsafe: (s: TemplateStringsArray) => unknown }) => tx.$executeRawUnsafe`DELETE FROM Channel`;',
  ],
  [
    'tagged $queryRawUnsafe on tx',
    'export const m = (tx: { $queryRawUnsafe: (s: TemplateStringsArray) => unknown }) => tx.$queryRawUnsafe`SELECT 1`;',
  ],
  [
    'tagged $queryRaw on another handle',
    'export const m = (client: { $queryRaw: (s: TemplateStringsArray) => unknown }) => client.$queryRaw`SELECT 1`;',
  ],
  [
    'tagged $executeRaw on another handle',
    'export const m = (client: { $executeRaw: (s: TemplateStringsArray) => unknown }) => client.$executeRaw`DELETE FROM Channel`;',
  ],
  [
    'a non-tagged $executeRaw call on tx',
    'export const m = (tx: { $executeRaw: (q: string) => unknown }) => tx.$executeRaw("DELETE FROM Channel");',
  ],
] as const) {
  test(`row lint red: ${name} fails lint in move-latest-rows.ts`, async () => {
    const { status, output } = await linter.lintText(`${realSource}\n${line}\n`, HELPER_FILE);
    assert.equal(status, 1, output);
    assert.match(output, RESTRICTED);
  });
}

// S3 P16b: the interpolation and value-import guards of the narrow raw-SQL block, each shown red.
test('row lint red: a call inside a tagged SQL interpolation fails the interpolation allow-list', async () => {
  const line =
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: unknown) => tx.$queryRaw`SELECT ${String(x)}`;';
  const { status, output } = await linter.lintText(`${realSource}\n${line}\n`, HELPER_FILE);
  assert.equal(status, 1, output);
  assert.match(output, /tagged SQL interpolation must be a plain identifier/);
});

test('row lint red: a call inside a tagged $executeRaw interpolation fails the interpolation allow-list', async () => {
  const line =
    'export const m = (tx: { $executeRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: unknown) => tx.$executeRaw`UPDATE Channel SET revision = ${String(x)}`;';
  const { status, output } = await linter.lintText(`${realSource}\n${line}\n`, HELPER_FILE);
  assert.equal(status, 1, output);
  assert.match(output, /tagged SQL interpolation must be a plain identifier/);
});

test('row lint red: a value import in move-latest-rows.ts fails the type-only rule', async () => {
  const line = "import { Prisma as PrismaValue } from '../../generated/prisma/client.ts';";
  const { status, output } = await linter.lintText(`${realSource}\n${line}\n`, HELPER_FILE);
  assert.equal(status, 1, output);
  assert.match(output, /only `import type` is allowed here/);
});

type Call = { kind: 'raw' | 'exec'; sql: string; values: unknown[] };

type Row = Record<string, unknown>;

/**
 * Fake Prisma.TransactionClient. The first raw read returns the active-project rows, the second the
 * locked latest-channel rows; the tagged $executeRaw returns `changed` (default: the locked row count).
 * Every call is recorded in order. Only tagged templates are offered, so string concatenation cannot reach the fake.
 */
function makeTx(projectRows: Row[], channelRows: Row[], changed?: number) {
  const calls: Call[] = [];
  let rawCount = 0;
  const tx = {
    $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<Row[]> {
      const sql = strings.join('?').replace(/\s+/g, ' ').trim();
      calls.push({ kind: 'raw', sql, values });
      rawCount += 1;
      return Promise.resolve(rawCount === 1 ? projectRows : channelRows);
    },
    $executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<number> {
      const sql = strings.join('?').replace(/\s+/g, ' ').trim();
      calls.push({ kind: 'exec', sql, values });
      return Promise.resolve(changed ?? channelRows.length);
    },
  };
  return { tx, calls };
}

const PROJECT_LOCK_SQL =
  'SELECT `id` FROM `Project` WHERE `status` = ? ORDER BY `id` FOR UPDATE';
const CHANNEL_LOCK_SQL =
  'SELECT `Channel`.`id`, `Project`.`key` AS `projectKey`, `Channel`.`name` AS `channelName`, `Channel`.`releaseId` AS `fromRelease` FROM `Channel` INNER JOIN `Project` ON `Project`.`id` = `Channel`.`projectId` WHERE `Project`.`status` = ? AND `Channel`.`policy` = ? AND (`Channel`.`releaseId` IS NULL OR `Channel`.`releaseId` <> ?) ORDER BY `Channel`.`id` FOR UPDATE';
const MOVE_UPDATE_SQL =
  'UPDATE `Channel` INNER JOIN `Project` ON `Project`.`id` = `Channel`.`projectId` SET `Channel`.`releaseId` = ?, `Channel`.`revision` = `Channel`.`revision` + 1, `Channel`.`updatedById` = ?, `Channel`.`updatedAt` = UTC_TIMESTAMP(3) WHERE `Project`.`status` = ? AND `Channel`.`policy` = ? AND (`Channel`.`releaseId` IS NULL OR `Channel`.`releaseId` <> ?)';
const MISMATCH_MESSAGE = 'move-latest: updated channel count differs from the locked rows';

const LOCKED_PROJECTS: Row[] = [{ id: 'p-alpha' }, { id: 'p-beta' }];
const LOCKED_LATEST: Row[] = [
  { id: 'c-1', projectKey: 'alpha', channelName: 'staging', fromRelease: null },
  { id: 'c-3', projectKey: 'beta', channelName: 'production', fromRelease: 'rel-1' },
];

test('row M1: locks active projects, then latest channels, both FOR UPDATE, with bound values', async () => {
  const { tx, calls } = makeTx(LOCKED_PROJECTS, LOCKED_LATEST);
  await moveLatestRowsOnTransaction(tx as never, 'rel-2', 'member-a');
  const raws = calls.filter((c) => c.kind === 'raw');
  assert.equal(raws.length, 2);
  assert.equal(raws[0]?.sql, PROJECT_LOCK_SQL);
  assert.deepEqual(raws[0]?.values, ['active']);
  assert.equal(raws[1]?.sql, CHANNEL_LOCK_SQL);
  assert.deepEqual(raws[1]?.values, ['active', 'latest', 'rel-2']);
});

test('row M2: the two locking reads run before the single UPDATE', async () => {
  const { tx, calls } = makeTx(LOCKED_PROJECTS, LOCKED_LATEST);
  await moveLatestRowsOnTransaction(tx as never, 'rel-2', 'member-a');
  assert.deepEqual(
    calls.map((c) => c.kind),
    ['raw', 'raw', 'exec'],
  );
});

test('row M3: one raw UPDATE repeats the locking predicate, sets releaseId, bumps revision, stamps updatedById and UTC updatedAt', async () => {
  const { tx, calls } = makeTx(LOCKED_PROJECTS, LOCKED_LATEST);
  await moveLatestRowsOnTransaction(tx as never, 'rel-2', 'member-a');
  const updates = calls.filter((c) => c.kind === 'exec');
  assert.equal(updates.length, 1);
  assert.equal(updates[0]?.sql, MOVE_UPDATE_SQL);
  assert.deepEqual(updates[0]?.values, ['rel-2', 'member-a', 'active', 'latest', 'rel-2']);
});

test('row M3b: release and actor ids are bound parameters, never concatenated into SQL text', async () => {
  const { tx, calls } = makeTx(LOCKED_PROJECTS, LOCKED_LATEST);
  await moveLatestRowsOnTransaction(tx as never, 'rel-2', 'member-a');
  assert.ok(
    calls.every((c) => !c.sql.includes('rel-2') && !c.sql.includes('member-a')),
    'no id text in any SQL string',
  );
});

test('row M4: returns projectKey, channelName and fromRelease for each moved channel', async () => {
  const { tx } = makeTx(LOCKED_PROJECTS, LOCKED_LATEST);
  const moved = await moveLatestRowsOnTransaction(tx as never, 'rel-2', 'member-a');
  assert.deepEqual(moved, [
    { projectKey: 'alpha', channelName: 'staging', fromRelease: null },
    { projectKey: 'beta', channelName: 'production', fromRelease: 'rel-1' },
  ]);
});

test('row M5: zero matching rows return an empty list and no UPDATE', async () => {
  const { tx, calls } = makeTx([], []);
  const moved = await moveLatestRowsOnTransaction(tx as never, 'rel-2', 'member-a');
  assert.deepEqual(moved, []);
  assert.equal(calls.filter((c) => c.kind === 'exec').length, 0);
  assert.equal(calls.filter((c) => c.kind === 'raw').length, 2);
});

// Design R1.1: the affected-row count must equal the locked rows, or the helper throws a plain Error.
for (const changed of [0, 1, 3]) {
  test(`row M6: ${changed} updated for 2 locked rows throws the fixed plain Error`, async () => {
    const { tx } = makeTx(LOCKED_PROJECTS, LOCKED_LATEST, changed);
    await assert.rejects(
      moveLatestRowsOnTransaction(tx as never, 'rel-2', 'member-a'),
      (error: unknown) =>
        error instanceof Error && error.name === 'Error' && error.message === MISMATCH_MESSAGE,
    );
  });
}

// S3 P17 (P16b review): a caller in src/server/projects/ cannot import the helper; the db-internal ban rejects it.
test('row L6 red: an import of move-latest-rows.ts from src/server/projects/ fails the internals ban', async () => {
  const source = [
    "import { moveLatestRowsOnTransaction } from '../db/move-latest-rows.ts';",
    'export const m = moveLatestRowsOnTransaction;',
    '',
  ].join('\n');
  const { status, output } = await linter.lintText(source, 'src/server/projects/move-latest.ts');
  assert.equal(status, 1, output);
  assert.match(output, /Import Studio db capability and internal modules only from src\/server\/db\/index\.ts/);
});
