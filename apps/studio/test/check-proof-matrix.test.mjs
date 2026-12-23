import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/check-proof-matrix.mjs', import.meta.url));
const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// Fixtures are temp dirs built from these small files; the real matrix is not used here.
const SRC = 'const alpha = 1;\nconst beta = 2;\n';
const IMPORT = "import { test } from 'node:test';";
const KBODY = [
  "test('known name', () => {});",
  "test('dup', () => {});",
  "test('dup', () => {});",
  'const row = `fx: ${m} 401 clear ${k}`;',
  'test(row, () => {});',
  '',
].join('\n');
const KTEST = `${IMPORT}\n${KBODY}`;
const SCRIPT_TEST = 'node scripts/check-test-wiring.mjs && node --experimental-strip-types --test test/k.test.ts';
const SCRIPTS = { test: SCRIPT_TEST, 'test:integration': 'node --test test/k.test.ts', 'typecheck:traps': 'tsc --noEmit -p test/types/tsconfig.json' };
// Stub rows make the base matrix hold the full pinned set (R02, R05-R10 added in K2b).
const stub = (id, lane, mutants, killers) => ({ id, lane, behaviour: 'b', entry: 'e', mutants, ...(killers ? { killers } : {}) });
const smut = (id) => ({ id: `${id}a`, file: 'src/x.ts', find: 'alpha', replace: 'gamma', killers: [{ file: 'test/k.test.ts', name: 'known name' }] });
const row = (m, id) => m.rows.find((r) => r.id === id);

const base = () => ({
  rows: [
    { id: 'R01', lane: 'node-test', behaviour: 'b', entry: 'e', mutants: [
      { id: 'R01a', file: 'src/x.ts', find: 'alpha', replace: 'gamma', killers: [{ file: 'test/k.test.ts', name: 'known name' }] },
    ] },
    { id: 'R03', lane: 'node-test', behaviour: 'b', entry: 'e', mutants: [
      { id: 'R03a', file: 'src/x.ts', find: 'beta', replace: 'delta', killers: [{ file: 'test/k.test.ts', name: 'fx: GET 401 clear x', template: 'fx: ${m} 401 clear ${k}' }] },
    ] },
    { id: 'R04', lane: 'node-test', behaviour: 'b', entry: 'e', mutants: [
      { id: 'R04a', file: 'src/x.ts', find: 'const beta', replace: 'let beta', killers: [{ file: 'test/k.test.ts', name: 'known name' }] },
    ] },
    stub('R02', 'none', []),
    stub('R05', 'node-test', [smut('R05')]),
    stub('R06', 'node-test', [smut('R06')]),
    stub('R07', 'node-test', [smut('R07')]),
    stub('R08', 'tsc-traps', [{ id: 'R08a', file: 'src/x.ts', find: 'alpha', replace: 'gamma', killers: [{ file: 'test/types/k.ts' }] }]),
    stub('R09', 'tidb-integration', [], [{ file: 'test/k.test.ts', name: 'known name' }]),
    stub('R10', 'node-test', [smut('R10')]),
  ],
  not_proven: [{ reason: 'r', row: 'R03' }, { reason: 'r', row: 'R02' }],
});

// fn maps the parsed base matrix (or returns a raw string); extra(put, root) adds or overrides files.
function build(fn = (m) => m, extra = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'proof-matrix-'));
  roots.push(root);
  const put = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put('package.json', JSON.stringify({ scripts: SCRIPTS }));
  put('src/x.ts', SRC);
  put('test/k.test.ts', KTEST);
  put('test/types/k.ts', 'export {};\n');
  put('test/types/tsconfig.json', JSON.stringify({ include: ['./k.ts'] }));
  extra(put, root);
  const m = fn(base());
  put('test/proof-matrix.json', typeof m === 'string' ? m : JSON.stringify(m));
  return spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' });
}

const mut = (m, r = 0, j = 0) => m.rows[r].mutants[j];
const killer = (m, r = 0, j = 0) => m.rows[r].mutants[j].killers[0];
const wire = (pkgTest) => (put) => put('package.json', JSON.stringify({ scripts: { ...SCRIPTS, test: pkgTest } }));

test('check-proof-matrix: base fixture passes', () => {
  const r = build();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /check-proof-matrix: ok/);
});

test('check-proof-matrix: banned flag outside the --test segment passes', () => {
  const r = build(undefined, wire(`node scripts/check-test-wiring.mjs --test-only && ${SCRIPT_TEST}`));
  assert.equal(r.status, 0, r.stderr);
});

const FLAGS = ['--test-only', '--test-name-pattern', '--test-skip-pattern', '--test-shard'];
const FLAG_RED = FLAGS.flatMap((flag) => [
  [`--test segment uses banned ${flag}`, (m) => m, wire(`${SCRIPT_TEST} ${flag}`), new RegExp(`banned flag: ${flag}\\n`)],
  [`--test segment uses banned ${flag}=value`, (m) => m, wire(`${SCRIPT_TEST} ${flag}=1`), new RegExp(`banned flag: ${flag}=1\\n`)],
]);

// The banned runner flags also apply to the test:integration segment.
const INTEG_FLAG_RED = FLAGS.map((flag) => [`test:integration segment uses banned ${flag}`, (m) => m, (put) => put('package.json', JSON.stringify({ scripts: { ...SCRIPTS, 'test:integration': `node --test ${flag} test/k.test.ts` } })), new RegExp(`banned flag: ${flag}\\n`)]);

const RED = [
  ['invalid JSON is unreadable', () => '{', undefined, /matrix unreadable/],
  ['missing top-level key', (m) => (delete m.not_proven, m), undefined, /matrix: missing key not_proven/],
  ['unknown top-level key', (m) => ({ ...m, extra: 1 }), undefined, /matrix: unknown key extra/],
  ['matrix must be an object', () => '[]', undefined, /matrix: must be an object/],
  ['empty rows', (m) => ({ ...m, rows: [] }), undefined, /rows must be a non-empty array/],
  ['missing row key', (m) => (delete m.rows[0].entry, m), undefined, /row R01: missing key entry/],
  ['unknown row key', (m) => ((m.rows[0].note = 1), m), undefined, /row R01: unknown key note/],
  ['row must be an object', (m) => ((m.rows[0] = 'nope'), m), undefined, /row undefined: must be an object/],
  ['row id must be a string', (m) => ((m.rows[0].id = ['R01']), m), undefined, /row R01: id must be a string/],
  ['unknown lane', (m) => ((m.rows[0].lane = 'bogus'), m), undefined, /row R01: unknown lane bogus/],
  ['pinned row missing', (m) => ({ ...m, rows: m.rows.slice(0, 2) }), undefined, /pinned row missing: R04/],
  ['row outside pinned map', (m) => (m.rows.push({ id: 'R11', lane: 'node-test', behaviour: 'b', entry: 'e', mutants: [] }), m), undefined, /row R11: row or lane differs from pinned map/],
  ['duplicate row id', (m) => ((m.rows[1].id = 'R01'), m), undefined, /duplicate row id/],
  ['empty mutants', (m) => ((m.rows[0].mutants = []), m), undefined, /row R01: mutants must be non-empty/],
  ['duplicate mutant id', (m) => ((m.rows[1].mutants[0].id = 'R01a'), m), undefined, /duplicate mutant id/],
  ['mutant must be an object', (m) => ((m.rows[0].mutants[0] = 7), m), undefined, /row R01 mutant undefined: must be an object/],
  ['mutant id must be a string', (m) => ((mut(m).id = ['R01a']), m), undefined, /row R01 mutant R01a: id must be a string/],
  ['missing mutant key', (m) => (delete mut(m).replace, m), undefined, /missing key replace/],
  ['unknown mutant key', (m) => ((mut(m).extra = 1), m), undefined, /unknown key extra/],
  ['absolute mutant file', (m) => ((mut(m).file = '/etc/passwd'), m), undefined, /file must be relative without \.\./],
  ['mutant file with ..', (m) => ((mut(m).file = 'src/../src/x.ts'), m), undefined, /file must be relative without \.\./],
  ['mutant file under src/generated', (m) => ((mut(m).file = 'src/generated/x.ts'), m), undefined, /not src\/generated/],
  ['mutant file outside src and app', (m) => ((mut(m).file = 'test/k.test.ts'), m), undefined, /must be under src or app/],
  ['mutant file missing', (m) => ((mut(m).file = 'src/nope.ts'), m), undefined, /mutant file missing: src\/nope\.ts/],
  ['mutant file via symlink', (m) => ((mut(m).file = 'src/link.ts'), m), (put, root) => symlinkSync(join(root, 'src/x.ts'), join(root, 'src/link.ts')), /symlink in mutant file path: src\/link\.ts/],
  ['anchor missing', (m) => ((mut(m).find = 'nope'), m), undefined, /anchor missing in src\/x\.ts/],
  ['anchor not unique', (m) => ((mut(m).find = 'const'), m), undefined, /anchor not unique in src\/x\.ts \(2 occurrences\)/],
  ['replace equals find', (m) => ((mut(m).replace = 'alpha'), m), undefined, /replace equals find/],
  ['replace not a string', (m) => ((mut(m).replace = 5), m), undefined, /replace must be a string/],
  ['find empty', (m) => ((mut(m).find = ''), m), undefined, /find must be non-empty/],
  ['killers empty', (m) => ((mut(m).killers = []), m), undefined, /killers must be non-empty/],
  ['killer must be an object', (m) => ((mut(m).killers[0] = 'x'), m), undefined, /row R01 mutant R01a: must be an object/],
  ['unknown killer key', (m) => ((killer(m).extra = 1), m), undefined, /unknown key extra/],
  ['killer missing name', (m) => (delete killer(m).name, m), undefined, /missing key name/],
  ['killer name must be a string', (m) => ((killer(m).name = 5), m), undefined, /killer name must be a string/],
  // HOLD a6477c2: killer file token outside --test; name only in a comment; `.test(` regex calls; template forms of both.
  ['killer file not wired', (m) => ((killer(m).file = 'test/other.test.ts'), m), (put) => put('test/other.test.ts', "test('known name', () => {});\n"), /killer file not wired in its lane script: test\/other\.test\.ts/],
  ['killer file missing', (m) => ((killer(m).file = 'test/gone.test.ts'), m), wire(`${SCRIPT_TEST} test/gone.test.ts`), /killer file missing: test\/gone\.test\.ts/],
  ['killer file only wired outside the --test segment', (m) => m, wire('node scripts/check-test-wiring.mjs test/k.test.ts && node --experimental-strip-types --test test/other.test.ts'), /killer file not wired in its lane script: test\/k\.test\.ts/],
  ['unknown literal test name', (m) => ((killer(m).name = 'nope'), m), undefined, /unknown test name in test\/k\.test\.ts: nope/],
  ['literal test name occurs twice', (m) => ((killer(m).name = 'dup'), m), undefined, /test name occurs 2 times in test\/k\.test\.ts: dup/],
  ['literal name only in a line comment', (m) => ((killer(m).name = 'commented out'), m), (put) => put('test/k.test.ts', KTEST + "// test('commented out', () => {});\n"), /unknown test name in test\/k\.test\.ts: commented out/],
  ['literal name only in a .test() regex call', (m) => ((killer(m).name = 'regex call'), m), (put) => put('test/k.test.ts', KTEST + "/x/.test('regex call');\n"), /unknown test name in test\/k\.test\.ts: regex call/],
  ['template only in a line comment', (m) => ((killer(m, 1).template = 'fx: ${m} 401 commented ${k}'), m), (put) => put('test/k.test.ts', KTEST + "// const row = `fx: ${m} 401 commented ${k}`;\n"), /template counted 0 times in test\/k\.test\.ts/],
  ['template only in a .test() regex call', (m) => ((killer(m, 1).template = 'fx: ${m} 402 regex ${k}'), m), (put) => put('test/k.test.ts', KTEST + "/x/.test(`fx: ${m} 402 regex ${k}`);\n"), /template counted 0 times in test\/k\.test\.ts/],
  // HOLD bfdf3e7: literal and template inside a block comment.
  ['literal name only in a block comment', (m) => ((killer(m).name = 'block only'), m), (put) => put('test/k.test.ts', KTEST + "/*\ntest('block only', () => {});\n*/\n"), /unknown test name in test\/k\.test\.ts: block only/],
  ['template only in a block comment', (m) => ((killer(m, 1).template = 'fx: ${m} 403 block ${k}'), m), (put) => put('test/k.test.ts', KTEST + "/*\nconst row = `fx: ${m} 403 block ${k}`;\n*/\n"), /template counted 0 times in test\/k\.test\.ts/],
  // HOLD 08e93c4: a block comment opened mid-line; a test line inside a multi-line template or a quoted string; `||` and `;` wiring.
  ['literal in a block comment opened after code', (m) => ((killer(m).name = 'mid line block'), m), (put) => put('test/k.test.ts', KTEST + "const a = 1; /*\ntest('mid line block', () => {});\n*/\n"), /unknown test name in test\/k\.test\.ts: mid line block/],
  ['literal inside a multi-line template literal', (m) => ((killer(m).name = 'in tpl'), m), (put) => put('test/k.test.ts', KTEST + "const s = `\ntest('in tpl', () => {});\n`;\n"), /unknown test name in test\/k\.test\.ts: in tpl/],
  ['literal inside a quoted string', (m) => ((killer(m).name = 'in quote'), m), (put) => put('test/k.test.ts', KTEST + "const q = \"test('in quote', () => {});\";\n"), /unknown test name in test\/k\.test\.ts: in quote/],
  ['killer file wired only after a || segment', (m) => m, wire('node --experimental-strip-types --test test/o.test.ts || echo test/k.test.ts'), /killer file not wired in its lane script: test\/k\.test\.ts/],
  ['killer file wired only after a ; segment', (m) => m, wire('node --experimental-strip-types --test test/o.test.ts; echo test/k.test.ts'), /killer file not wired in its lane script: test\/k\.test\.ts/],
  ['mutation: killer', (m) => ((killer(m).name = 'mutation: x'), m), undefined, /mutation: killer is not allowed/],
  ['template without placeholder', (m) => ((killer(m, 1).template = 'plain text only here'), m), undefined, /template has no \$\{/],
  ['template under 10 literal characters', (m) => ((killer(m, 1).template = 'a${b}c'), m), undefined, /template has under 10 literal characters/],
  ['template not found in killer file', (m) => ((killer(m, 1).template = 'fx: ${m} 9999 clear ${k}'), m), undefined, /template counted 0 times in test\/k\.test\.ts/],
  ['template counted twice in killer file', (m) => m, (put) => put('test/k.test.ts', `${KTEST}test(row, () => {});\n`), /template counted 2 times in test\/k\.test\.ts/],
  ['name does not match template', (m) => ((killer(m, 1).name = 'other'), m), undefined, /name does not match template: other/],
  ['template wildcard matches empty at the end', (m) => ((killer(m, 1).name = 'fx: GET 401 clear '), m), undefined, /name does not match template: fx: GET 401 clear \n/],
  ['template wildcard matches empty at the start', (m) => ((killer(m, 1).name = 'fx:  401 clear x'), m), undefined, /name does not match template: fx: {2}401 clear x\n/],
  ['template wildcard: name with the wrong start', (m) => ((killer(m, 1).name = 'zz: GET 401 clear x'), m), undefined, /name does not match template: zz: GET 401 clear x\n/],
  ['template wildcard: name with the wrong end', (m) => ((killer(m, 1).template = 'fx: ${m} 404 ${k} done'), (killer(m, 1).name = 'fx: GET 404 x dome'), m), (put) => put('test/k.test.ts', `${KTEST}test(\`fx: \${m} 404 \${k} done\`, () => {});\n`), /name does not match template: fx: GET 404 x dome\n/],
  ['non-string template array with placeholder', (m) => ((killer(m, 1).template = ['fx: ${m} 401 clear ${k}']), m), undefined, /template must be a string/],
  ['non-string template number', (m) => ((killer(m, 1).template = 5), m), undefined, /template must be a string/],
  ['killer file with a syntax error', (m) => m, (put) => put('test/k.test.ts', `${KTEST}}\n`), /test\/k\.test\.ts: Declaration or statement expected\./],
  ['killer file with an unsupported extension', (m) => ((killer(m).file = 'test/k.js'), m), (put) => { put('test/k.js', KTEST); wire(`${SCRIPT_TEST} test/k.js`)(put); }, /test\/k\.js: unsupported extension/],
  ['test not imported from node:test', (m) => m, (put) => put('test/k.test.ts', KBODY), /test is not imported from node:test/],
  ['test declared outside node:test', (m) => m, (put) => put('test/k.test.ts', `const test = (n, f) => f();\n${KBODY}`), /test is declared, shadowed or not from node:test/],
  ['not_proven unknown key', (m) => ((m.not_proven = [{ reason: 'r', extra: 1 }]), m), undefined, /not_proven: unknown key extra/],
  ['not_proven missing reason', (m) => ((m.not_proven = [{ row: 'R03' }]), m), undefined, /not_proven: missing key reason/],
  ['not_proven unknown row', (m) => ((m.not_proven = [{ reason: 'r', row: 'R99' }]), m), undefined, /not_proven: unknown row R99/],
  ['not_proven must be an array', (m) => ((m.not_proven = 'x'), m), undefined, /not_proven must be an array/],
  // K2b lanes: tidb-integration killers, none rows, tsc-traps killers and the pinned map.
  ['tidb killer not in test:integration', (m) => ((row(m, 'R09').killers[0].file = 'test/types/k.ts'), m), undefined, /killer file not wired in its lane script: test\/types\/k\.ts/],
  ['tidb killer wired only in the test script', (m) => ((row(m, 'R09').killers[0].file = 'test/o.test.ts'), m), (put) => { put('test/o.test.ts', "test('known name', () => {});\n"); put('package.json', JSON.stringify({ scripts: { ...SCRIPTS, test: `${SCRIPT_TEST} test/o.test.ts` } })); }, /killer file not wired in its lane script: test\/o\.test\.ts/],
  ['tidb row without killers',(m) => (delete row(m, 'R09').killers, m), undefined, /row R09: missing key killers/],
  ['tidb row with empty killers', (m) => ((row(m, 'R09').killers = []), m), undefined, /row R09: killers must be non-empty/],
  ['tidb killer name unknown', (m) => ((row(m, 'R09').killers[0].name = 'nope'), m), undefined, /unknown test name in test\/k\.test\.ts: nope/],
  ['tidb row with a mutant', (m) => (row(m, 'R09').mutants.push(smut('R09')), m), undefined, /row R09: mutants must be empty/],
  ['node row with killers key', (m) => ((row(m, 'R01').killers = []), m), undefined, /row R01: unknown key killers/],
  ['none row with a mutant', (m) => (row(m, 'R02').mutants.push(smut('R02')), m), undefined, /row R02: mutants must be empty/],
  ['none row without not_proven', (m) => ((m.not_proven = m.not_proven.filter((np) => np.row !== 'R02')), m), undefined, /row R02: lane none needs a not_proven entry/],
  ['tsc row without mutants', (m) => ((row(m, 'R08').mutants = []), m), undefined, /row R08: mutants must be non-empty/],
  ['tsc killer with a name key', (m) => ((row(m, 'R08').mutants[0].killers[0].name = 'known name'), m), undefined, /row R08 mutant R08a: unknown key name/],
  ['tsc killer outside test/types', (m) => ((row(m, 'R08').mutants[0].killers[0].file = 'test/k.test.ts'), m), (put) => put('test/types/tsconfig.json', JSON.stringify({ include: ['./k.ts', '../k.test.ts'] })), /tsc killer not in tsconfig include: test\/k\.test\.ts/],
  ['tsc killer not in the traps tsconfig', (m) => ((row(m, 'R08').mutants[0].killers[0].file = 'test/types/extra.ts'), m), (put) => put('test/types/extra.ts', 'export {};\n'), /tsc killer not in tsconfig include: test\/types\/extra\.ts/],
  ['typecheck:traps does not run the traps tsconfig', (m) => m, (put) => put('package.json', JSON.stringify({ scripts: { ...SCRIPTS, 'typecheck:traps': 'tsc --noEmit' } })), /row R08: typecheck:traps does not run test\/types\/tsconfig\.json/],
  ['tsc row changed to node-test lane', (m) => ((row(m, 'R08').lane = 'node-test'), m), undefined, /row R08: row or lane differs from pinned map/],
  ['node row with non-array mutants', (m) => ((row(m, 'R01').mutants = 'x'), m), undefined, /row R01: mutants must be an array/],
  ['none row with string mutants', (m) => ((row(m, 'R02').mutants = 'x'), m), undefined, /row R02: mutants must be an array/],
  ['tidb row with string mutants', (m) => ((row(m, 'R09').mutants = 'x'), m), undefined, /row R09: mutants must be an array/],
  ['tidb row with object mutants', (m) => ((row(m, 'R09').mutants = {}), m), undefined, /row R09: mutants must be an array/],
  ['tidb row with null mutants', (m) => ((row(m, 'R09').mutants = null), m), undefined, /row R09: mutants must be an array/],
  ['typecheck:traps path present but tsc not run', (m) => m, (put) => put('package.json', JSON.stringify({ scripts: { ...SCRIPTS, 'typecheck:traps': 'node -e 0 && echo test/types/tsconfig.json' } })), /row R08: typecheck:traps does not run test\/types\/tsconfig\.json/],
  ['typecheck:traps uses ||', (m) => m, (put) => put('package.json', JSON.stringify({ scripts: { ...SCRIPTS, 'typecheck:traps': 'tsc --noEmit -p test/types/tsconfig.json || true' } })), /typecheck:traps must not use \|\|/],
  ...FLAG_RED,
  ...INTEG_FLAG_RED,
];

for (const [name, fn, extra, re] of RED) {
  test(`check-proof-matrix red: ${name}`, () => {
    const r = build(fn, extra);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, re);
  });
}

test('check-proof-matrix: real studio matrix passes the static validator', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /check-proof-matrix: ok/);
});
