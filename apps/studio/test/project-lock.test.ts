import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { lockProjectOnTransaction } from '../src/server/db/project-lock.ts';
import { createSandboxLinter, createStudioLintSandbox, studioRoot } from './auth-temp-sandbox.ts';

const LOCK_FILE = 'src/server/db/project-lock.ts';
const realSource = readFileSync(join(studioRoot, LOCK_FILE), 'utf8');

const sandbox = createStudioLintSandbox();
after(() => sandbox.cleanup());
const linter = await createSandboxLinter(sandbox);

const RESTRICTED = /error .*no-restricted-syntax/;

// Each mutant is appended to the real file as a module-level export, so only the mutant can fail.
// Tagged $queryRaw on `tx` is the allowed form; every row below is a form the narrow block must ban.
const RED_MUTANTS: Array<[string, string]> = [
  [
    'tagged $executeRaw on tx',
    'export const m = (tx: { $executeRaw: (s: TemplateStringsArray) => unknown }) => tx.$executeRaw`DELETE FROM Project`;',
  ],
  [
    'tagged $queryRaw on another handle',
    'export const m = (client: { $queryRaw: (s: TemplateStringsArray) => unknown }) => client.$queryRaw`SELECT 1`;',
  ],
  [
    '$queryRawUnsafe call on tx',
    'export const m = (tx: { $queryRawUnsafe: (q: string) => unknown }, x: string) => tx.$queryRawUnsafe(x);',
  ],
  [
    'tx.$queryRaw(Prisma.raw(x))',
    'export const m = (tx: { $queryRaw: (q: unknown) => unknown }, x: string) => tx.$queryRaw(Prisma.raw(x));',
  ],
  ['Prisma.sql tagged', 'export const m = (x: string) => Prisma.sql`SELECT ${x}`;'],
  [
    'computed tx[$queryRaw] tag',
    "export const m = (tx: Record<string, (s: TemplateStringsArray, ...v: unknown[]) => unknown>, x: string) => tx['$queryRaw']`SELECT ${x}`;",
  ],
  [
    'detached $queryRaw alias',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray) => unknown }) => { const q = tx.$queryRaw; return q`SELECT 1`; };',
  ],
  [
    'destructured $queryRaw',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray) => unknown }) => { const { $queryRaw } = tx; return $queryRaw`SELECT 1`; };',
  ],
  ['as unknown cast', 'export const m = (x: unknown) => x as unknown as string;'],
  ['Reflect.get on tx', 'export const m = (tx: object) => Reflect.get(tx, "$queryRaw");'],
  ['non-literal import()', 'export const m = (s: string) => import(s);'],
  [
    'auditLog.deleteMany on db',
    'export const m = (db: { auditLog: { deleteMany: () => unknown } }) => db.auditLog.deleteMany();',
  ],
  [
    'value import of Prisma',
    "import { Prisma } from '../../generated/prisma/client.ts';\nexport const m = () => Prisma;",
  ],
  [
    'call inside tagged interpolation, no import',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: string) => tx.$queryRaw`SELECT ${String(x)}`;',
  ],
  [
    'destructured raw from imported Prisma',
    "import { Prisma } from '../../generated/prisma/client.ts';\nexport const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: string) => { const { raw } = Prisma; return tx.$queryRaw`SELECT ${raw(x)}`; };",
  ],
  [
    'Prisma aliased as P2, P2.raw in interpolation',
    "import { Prisma as P2 } from '../../generated/prisma/client.ts';\nexport const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: string) => tx.$queryRaw`SELECT ${P2.raw(x)}`;",
  ],
  [
    'named import raw in interpolation',
    "import { raw } from '../../generated/prisma/client.ts';\nexport const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: string) => tx.$queryRaw`SELECT ${raw(x)}`;",
  ],
  [
    'assignment-aliased $executeRaw',
    'export const m = (tx: { $executeRaw: (s: TemplateStringsArray) => unknown }, holder: { q?: unknown }) => { holder.q = tx.$executeRaw; return holder.q; };',
  ],
  // Allow-list: each row is one banned node type at the interpolation, with no call under a member.
  [
    'interpolation: logical x && y',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: string, y: string) => tx.$queryRaw`SELECT ${x && y}`;',
  ],
  [
    'interpolation: non-null x!',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: string | undefined) => tx.$queryRaw`SELECT ${x!}`;',
  ],
  [
    'interpolation: ternary',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: string, y: string) => tx.$queryRaw`SELECT ${x ? y : x}`;',
  ],
  [
    'interpolation: new X()',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }) => tx.$queryRaw`SELECT ${new Map()}`;',
  ],
  [
    'interpolation: optional chain x?.y',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: { y?: string }) => tx.$queryRaw`SELECT ${x?.y}`;',
  ],
  [
    'member in interpolation whose object is a call, f(x).y',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, f: (v: string) => { y: string }, x: string) => tx.$queryRaw`SELECT ${f(x).y}`;',
  ],
  [
    'member in interpolation whose computed property is a call, rows[f(x)]',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, rows: string[], f: (v: string) => number, x: string) => tx.$queryRaw`SELECT ${rows[f(x)]}`;',
  ],
  // Module graph: no dynamic import() of a non-stdio module, no export ... from.
  [
    'dynamic import() of a literal non-stdio module',
    "export const m = () => import('./other.ts');",
  ],
  [
    'export named from another module',
    "export { raw } from '../../generated/prisma/client.ts';",
  ],
  ['export star from another module', "export * from './other.ts';"],
];

test('row lint: the real project-lock.ts lints clean under the narrow block', async () => {
  const { status, output } = await linter.lintText(realSource, LOCK_FILE);
  assert.equal(status, 0, output);
});

for (const [name, line] of RED_MUTANTS) {
  test(`row lint red: ${name} fails lint in project-lock.ts`, async () => {
    const { status, output } = await linter.lintText(`${realSource}\n${line}\n`, LOCK_FILE);
    assert.equal(status, 1, output);
    assert.match(output, RESTRICTED);
  });
}

type Recorded = { sql: string; values: unknown[] };
type Row = Record<string, unknown>;

const PROJECTS: Row[] = [
  { id: 'p-alpha', key: 'alpha', name: 'Alpha', status: 'active', archivedAt: null },
  { id: 'p-beta', key: 'beta', name: 'Beta', status: 'active', archivedAt: null },
];

const CHANNELS: Row[] = [
  { id: 'c-1', projectId: 'p-alpha', name: 'production', policy: 'pinned', releaseId: null, revision: 1 },
  { id: 'c-2', projectId: 'p-alpha', name: 'staging', policy: 'latest', releaseId: null, revision: 3 },
  { id: 'c-3', projectId: 'p-beta', name: 'production', policy: 'latest', releaseId: null, revision: 1 },
];

/**
 * Fake transaction handle. It records each tagged call's SQL (values replaced by ?) and bound values.
 * It answers from the fixture, honouring the `key = ?` or `projectId = ?` predicate the SQL carries;
 * a channel query without that predicate sees every row, as the database would.
 * It refuses calls that are not method calls on this handle, so a detached $queryRaw fails.
 */
class FakeTx {
  readonly recorded: Recorded[] = [];
  readonly projects: Row[];
  readonly channels: Row[];

  constructor(projects: Row[], channels: Row[]) {
    this.projects = projects;
    this.channels = channels;
  }

  $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> {
    if (!(this instanceof FakeTx)) throw new Error('$queryRaw must run on the transaction handle');
    const sql = strings.join('?').replace(/\s+/g, ' ').trim();
    this.recorded.push({ sql, values });
    return Promise.resolve(this.answer(sql, values));
  }

  answer(sql: string, values: unknown[]): unknown[] {
    if (sql.includes('FROM `Project`')) return this.projects.filter((p) => p.key === values[0]);
    if (sql.includes('FROM `Channel`')) {
      return sql.includes('`projectId` = ?')
        ? this.channels.filter((c) => c.projectId === values[0])
        : this.channels;
    }
    throw new Error(`unexpected SQL: ${sql}`);
  }
}

test('row K1: unknown key returns null after one locking read and no channel read', async () => {
  const tx = new FakeTx(PROJECTS, CHANNELS);
  const lock = await lockProjectOnTransaction(tx as never, 'missing');
  assert.equal(lock, null);
  assert.equal(tx.recorded.length, 1);
  assert.match(tx.recorded[0]?.sql ?? '', /FROM `Project` WHERE `key` = \? FOR UPDATE$/);
  assert.deepEqual(tx.recorded[0]?.values, ['missing']);
});

test('row K2: channels returned only for the locked project, Project locked before Channel', async () => {
  const tx = new FakeTx(PROJECTS, CHANNELS);
  const lock = await lockProjectOnTransaction(tx as never, 'alpha');
  assert.deepEqual(lock?.project, PROJECTS[0]);
  assert.deepEqual(
    lock?.channels.map((c) => c.id),
    ['c-1', 'c-2'],
  );
  assert.equal(tx.recorded.length, 2);
  assert.match(tx.recorded[0]?.sql ?? '', /FROM `Project` WHERE `key` = \? FOR UPDATE$/);
  assert.match(
    tx.recorded[1]?.sql ?? '',
    /FROM `Channel` WHERE `projectId` = \? ORDER BY `id` FOR UPDATE$/,
  );
  assert.deepEqual(tx.recorded[1]?.values, ['p-alpha']);
});
