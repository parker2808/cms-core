import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { lockDraftOnTransaction } from '../src/server/db/draft-lock.ts';
import { createSandboxLinter, createStudioLintSandbox, studioRoot } from './auth-temp-sandbox.ts';

// S4 P7 fix: the draft row lock used by saveTokens and applyTokenImport. A current read (FOR UPDATE), so the
// revision check sees the latest committed row, not the transaction-start snapshot. Narrow raw-SQL block.

const HELPER_FILE = 'src/server/db/draft-lock.ts';
const realSource = readFileSync(join(studioRoot, HELPER_FILE), 'utf8');

const sandbox = createStudioLintSandbox();
after(() => sandbox.cleanup());
const linter = await createSandboxLinter(sandbox);

const RESTRICTED = /error .*no-restricted-syntax/;

const RED_LINES: Array<[string, string]> = [
  [
    'tagged $executeRaw on tx',
    'export const m = (tx: { $executeRaw: (s: TemplateStringsArray) => unknown }) => tx.$executeRaw`DELETE FROM Draft`;',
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
    'call inside tagged interpolation',
    'export const m = (tx: { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => unknown }, x: string) => tx.$queryRaw`SELECT ${String(x)}`;',
  ],
  [
    'value import of Prisma',
    "import { Prisma } from '../../generated/prisma/client.ts';\nexport const m = () => Prisma;",
  ],
];

test('row lint: the real draft-lock.ts lints clean under the narrow block', async () => {
  const { status, output } = await linter.lintText(realSource, HELPER_FILE);
  assert.equal(status, 0, output);
});

for (const [name, line] of RED_LINES) {
  test(`row lint red: ${name} fails lint in draft-lock.ts`, async () => {
    const { status, output } = await linter.lintText(`${realSource}\n${line}\n`, HELPER_FILE);
    assert.equal(status, 1, output);
    assert.match(output, RESTRICTED);
  });
}

type Recorded = { sql: string; values: unknown[] };
type Row = Record<string, unknown>;

const DRAFTS: Row[] = [
  { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: '{"schemaVersion":1,"values":{}}', revision: 4 },
  {
    id: 'd-beta',
    kind: 'tokens',
    scope: 'beta',
    key: 'default',
    doc: '{"schemaVersion":1,"values":{"builder-text":{"light":"#202020"}}}',
    revision: 7,
  },
];

/**
 * Fake transaction handle. It records each tagged call's SQL (values replaced by ?) and bound values, and
 * answers from the fixture by the bound scope. It refuses calls that are not method calls on this handle.
 * The doc comes back as JSON text, as a CAST to CHAR returns it.
 */
class FakeTx {
  readonly recorded: Recorded[] = [];

  $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> {
    if (!(this instanceof FakeTx)) throw new Error('$queryRaw must run on the transaction handle');
    const sql = strings.join('?').replace(/\s+/g, ' ').trim();
    this.recorded.push({ sql, values });
    const [kind, scope, key] = values;
    return Promise.resolve(DRAFTS.filter((row) => row.kind === kind && row.scope === scope && row.key === key));
  }
}

test('row L1: one locking read on Draft, keyed by kind, scope and key, all bound', async () => {
  const tx = new FakeTx();
  await lockDraftOnTransaction(tx as never, { kind: 'tokens', scope: 'beta', key: 'default' });
  assert.equal(tx.recorded.length, 1, 'no other read');
  assert.match(
    tx.recorded[0]?.sql ?? '',
    /^SELECT `id`, CAST\(`doc` AS CHAR\) AS `doc`, `revision` FROM `Draft` WHERE `kind` = \? AND `scope` = \? AND `key` = \? FOR UPDATE$/,
  );
  assert.deepEqual(tx.recorded[0]?.values, ['tokens', 'beta', 'default']);
});

test('row L2: the current revision and the stored document, parsed from JSON text', async () => {
  const tx = new FakeTx();
  const row = await lockDraftOnTransaction(tx as never, { kind: 'tokens', scope: 'beta', key: 'default' });
  assert.deepEqual(row, {
    id: 'd-beta',
    doc: { schemaVersion: 1, values: { 'builder-text': { light: '#202020' } } },
    revision: 7,
  });
});

test('row L3: no row for the scope is null, with no revision to compare', async () => {
  const tx = new FakeTx();
  const row = await lockDraftOnTransaction(tx as never, { kind: 'tokens', scope: 'gamma', key: 'default' });
  assert.equal(row, null);
  assert.equal(tx.recorded.length, 1);
});
