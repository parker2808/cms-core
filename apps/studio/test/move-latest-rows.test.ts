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

for (const [name, line] of [
  [
    'tagged $executeRaw on tx',
    'export const m = (tx: { $executeRaw: (s: TemplateStringsArray) => unknown }) => tx.$executeRaw`DELETE FROM Channel`;',
  ],
  [
    'tagged $queryRaw on another handle',
    'export const m = (client: { $queryRaw: (s: TemplateStringsArray) => unknown }) => client.$queryRaw`SELECT 1`;',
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

test('row lint red: a value import in move-latest-rows.ts fails the type-only rule', async () => {
  const line = "import { Prisma as PrismaValue } from '../../generated/prisma/client.ts';";
  const { status, output } = await linter.lintText(`${realSource}\n${line}\n`, HELPER_FILE);
  assert.equal(status, 1, output);
  assert.match(output, /only `import type` is allowed here/);
});

type Call =
  | { kind: 'raw'; sql: string; values: unknown[] }
  | { kind: 'updateMany'; args: unknown };

type Row = Record<string, unknown>;

/**
 * Fake Prisma.TransactionClient. The first raw call returns the active-project rows, the second the
 * locked latest-channel rows. Every raw call and the channel updateMany are recorded in order.
 * Raw calls use the tagged-template form only, so string concatenation cannot reach the fake.
 */
function makeTx(projectRows: Row[], channelRows: Row[]) {
  const calls: Call[] = [];
  let rawCount = 0;
  const tx = {
    $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<Row[]> {
      const sql = strings.join('?').replace(/\s+/g, ' ').trim();
      calls.push({ kind: 'raw', sql, values });
      rawCount += 1;
      return Promise.resolve(rawCount === 1 ? projectRows : channelRows);
    },
    channel: {
      updateMany(args: unknown): Promise<{ count: number }> {
        calls.push({ kind: 'updateMany', args });
        return Promise.resolve({ count: 2 });
      },
    },
  };
  return { tx, calls };
}

const PROJECT_LOCK_SQL =
  'SELECT `id` FROM `Project` WHERE `status` = ? ORDER BY `id` FOR UPDATE';
const CHANNEL_LOCK_SQL =
  'SELECT `Channel`.`id`, `Project`.`key` AS `projectKey`, `Channel`.`name` AS `channelName`, `Channel`.`releaseId` AS `fromRelease` FROM `Channel` INNER JOIN `Project` ON `Project`.`id` = `Channel`.`projectId` WHERE `Project`.`status` = ? AND `Channel`.`policy` = ? AND (`Channel`.`releaseId` IS NULL OR `Channel`.`releaseId` <> ?) ORDER BY `Channel`.`id` FOR UPDATE';

const LOCKED_PROJECTS: Row[] = [{ id: 'p-alpha' }, { id: 'p-beta' }];
const LOCKED_LATEST: Row[] = [
  { id: 'c-1', projectKey: 'alpha', channelName: 'staging', fromRelease: null },
  { id: 'c-3', projectKey: 'beta', channelName: 'production', fromRelease: 'rel-1' },
];

test('row M1: locks active projects, then latest channels, both FOR UPDATE, with bound values', async () => {
  const { tx, calls } = makeTx(LOCKED_PROJECTS, LOCKED_LATEST);
  await moveLatestRowsOnTransaction(tx as never, 'rel-2');
  const raws = calls.filter((c) => c.kind === 'raw');
  assert.equal(raws.length, 2);
  assert.equal(raws[0]?.kind === 'raw' && raws[0].sql, PROJECT_LOCK_SQL);
  assert.deepEqual(raws[0]?.kind === 'raw' && raws[0].values, ['active']);
  assert.equal(raws[1]?.kind === 'raw' && raws[1].sql, CHANNEL_LOCK_SQL);
  assert.deepEqual(raws[1]?.kind === 'raw' && raws[1].values, ['active', 'latest', 'rel-2']);
  assert.ok(
    raws.every((c) => c.kind === 'raw' && !c.sql.includes('rel-2')),
    'release id is bound, never concatenated into SQL text',
  );
});

test('row M2: the two locking reads run before the single updateMany', async () => {
  const { tx, calls } = makeTx(LOCKED_PROJECTS, LOCKED_LATEST);
  await moveLatestRowsOnTransaction(tx as never, 'rel-2');
  assert.deepEqual(
    calls.map((c) => c.kind),
    ['raw', 'raw', 'updateMany'],
  );
});

test('row M3: one updateMany over the locked channel ids, sets releaseId and bumps revision', async () => {
  const { tx, calls } = makeTx(LOCKED_PROJECTS, LOCKED_LATEST);
  await moveLatestRowsOnTransaction(tx as never, 'rel-2');
  const updates = calls.filter((c) => c.kind === 'updateMany');
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0], {
    kind: 'updateMany',
    args: {
      where: { id: { in: ['c-1', 'c-3'] } },
      data: { releaseId: 'rel-2', revision: { increment: 1 } },
    },
  });
});

test('row M4: returns projectKey, channelName and fromRelease for each moved channel', async () => {
  const { tx } = makeTx(LOCKED_PROJECTS, LOCKED_LATEST);
  const moved = await moveLatestRowsOnTransaction(tx as never, 'rel-2');
  assert.deepEqual(moved, [
    { projectKey: 'alpha', channelName: 'staging', fromRelease: null },
    { projectKey: 'beta', channelName: 'production', fromRelease: 'rel-1' },
  ]);
});

test('row M5: zero matching rows return an empty list and no update', async () => {
  const { tx, calls } = makeTx([], []);
  const moved = await moveLatestRowsOnTransaction(tx as never, 'rel-2');
  assert.deepEqual(moved, []);
  assert.equal(calls.filter((c) => c.kind === 'updateMany').length, 0);
  assert.equal(calls.filter((c) => c.kind === 'raw').length, 2);
});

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
