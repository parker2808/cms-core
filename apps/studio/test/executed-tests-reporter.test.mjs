import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkTestWiring } from '../scripts/check-test-wiring.mjs';

const studioRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const reporter = join(studioRoot, 'scripts/executed-tests-reporter.mjs');
const dirs = [];
const NOTE = 'executed check: no executed test in ';
const GOOD = "import { test } from 'node:test';\ntest('good', () => {});\n";

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

// Writes `files` into a fresh temp dir and runs the shipped reporter on `listed` (default: every *.test.mjs).
function run(files, { listed, extra = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'executed-check-'));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    const dest = join(dir, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, body);
  }
  const names = listed ?? Object.keys(files).filter((name) => name.endsWith('.test.mjs'));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(
    process.execPath,
    ['--test', `--test-reporter=${reporter}`, '--test-reporter-destination=stdout', ...extra, ...names.map((n) => join(dir, n))],
    { cwd: dir, encoding: 'utf8', env },
  );
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

function notes(out) {
  return out.split('\n').filter((line) => line.startsWith(NOTE));
}

function assertNamed(result, badName) {
  assert.equal(result.status, 1, result.out);
  assert.ok(notes(result.out).some((line) => line.endsWith(`/${badName}`)), result.out);
  assert.ok(!notes(result.out).some((line) => line.endsWith('/good.test.mjs')), result.out);
}

const IMPORT = "import { test } from 'node:test';\n";

test('row 1: good file passes (positive control)', () => {
  const result = run({ 'good.test.mjs': GOOD });
  assert.equal(result.status, 0, result.out);
  assert.equal(notes(result.out).length, 0, result.out);
  assert.match(result.out, /executed check: 1 test files executed/);
});

test('row 2: empty file is named', () => {
  assertNamed(run({ 'bad.test.mjs': '', 'good.test.mjs': GOOD }), 'bad.test.mjs');
});

test('row 3: process.exit(0) at top level is named', () => {
  assertNamed(run({ 'bad.test.mjs': `${IMPORT}process.exit(0);\n`, 'good.test.mjs': GOOD }), 'bad.test.mjs');
});

test('row 4: test with skip option only is named', () => {
  assertNamed(
    run({ 'bad.test.mjs': `${IMPORT}test('s', { skip: true }, () => {});\n`, 'good.test.mjs': GOOD }),
    'bad.test.mjs',
  );
});

test('row 5: t.skip() in body only is named', () => {
  assertNamed(
    run({ 'bad.test.mjs': `${IMPORT}test('s', (t) => { t.skip(); });\n`, 'good.test.mjs': GOOD }),
    'bad.test.mjs',
  );
});

test('row 6: todo only is named', () => {
  assertNamed(
    run({ 'bad.test.mjs': `${IMPORT}test('t', { todo: true }, () => {});\n`, 'good.test.mjs': GOOD }),
    'bad.test.mjs',
  );
});

test('row 7: empty describe is named', () => {
  assertNamed(
    run({
      'bad.test.mjs': "import { describe } from 'node:test';\ndescribe('d', () => {});\n",
      'good.test.mjs': GOOD,
    }),
    'bad.test.mjs',
  );
});

test('row 8: describe with only a skipped test is named', () => {
  assertNamed(
    run({
      'bad.test.mjs': `${IMPORT}import { describe } from 'node:test';\ndescribe('d', () => { test('s', { skip: true }, () => {}); });\n`,
      'good.test.mjs': GOOD,
    }),
    'bad.test.mjs',
  );
});

test('row 9: tests declared by an imported helper pass', () => {
  const result = run({
    'helper.mjs': `${IMPORT}test('from helper', () => {});\n`,
    'caller.test.mjs': "import './helper.mjs';\n",
  });
  assert.equal(result.status, 0, result.out);
  assert.equal(notes(result.out).length, 0, result.out);
});

test('row 10: one skipped plus one passing test passes', () => {
  const result = run({
    'mixed.test.mjs': `${IMPORT}test('s', { skip: true }, () => {});\ntest('p', () => {});\n`,
  });
  assert.equal(result.status, 0, result.out);
  assert.equal(notes(result.out).length, 0, result.out);
});

test('row 11: failing test only fails the run but is not named by the executed check', () => {
  const result = run({
    'fail.test.mjs': `${IMPORT}test('f', () => { throw new Error('boom'); });\n`,
    'good.test.mjs': GOOD,
  });
  assert.equal(result.status, 1, result.out);
  assert.equal(notes(result.out).some((line) => line.endsWith('/fail.test.mjs')), false, result.out);
});

test('row 12: --test-only with no only is named; the companion with only is not', () => {
  const result = run(
    {
      'bad.test.mjs': `${IMPORT}test('plain', () => {});\n`,
      'good.test.mjs': `${IMPORT}test('ok', { only: true }, () => {});\n`,
    },
    { extra: ['--test-only'] },
  );
  assertNamed(result, 'bad.test.mjs');
});

test('row 13: symlinked listed path matches the realpath of the summary file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'executed-check-link-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'real'));
  writeFileSync(join(dir, 'real/good.test.mjs'), GOOD);
  symlinkSync(join(dir, 'real'), join(dir, 'link'));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const linked = spawnSync(
    process.execPath,
    ['--test', `--test-reporter=${reporter}`, '--test-reporter-destination=stdout', join(dir, 'link/good.test.mjs')],
    { cwd: dir, encoding: 'utf8', env },
  );
  assert.equal(linked.status, 0, `${linked.stdout}${linked.stderr}`);
  assert.equal(notes(`${linked.stdout}${linked.stderr}`).length, 0);
});

test('row 15: same basename in two directories is not a match', () => {
  const result = run(
    {
      'a/same.test.mjs': `${IMPORT}test('s', { skip: true }, () => {});\n`,
      'b/same.test.mjs': GOOD,
    },
    { listed: ['a/same.test.mjs', 'b/same.test.mjs'] },
  );
  assert.equal(result.status, 1, result.out);
  assert.ok(notes(result.out).some((line) => line.endsWith('/a/same.test.mjs')), result.out);
  assert.ok(!notes(result.out).some((line) => line.endsWith('/b/same.test.mjs')), result.out);
});

test('row 14: real package.json carries the four reporter flags on both scripts', () => {
  const manifest = JSON.parse(readFileSync(join(studioRoot, 'package.json'), 'utf8'));
  const flags = [
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    '--test-reporter=./scripts/executed-tests-reporter.mjs',
    '--test-reporter-destination=stdout',
  ];
  for (const flag of flags) {
    assert.ok(manifest.scripts.test.includes(` ${flag} `), `test missing ${flag}`);
    assert.ok(manifest.scripts['test:integration'].includes(` ${flag} `), `test:integration missing ${flag}`);
  }
  assert.ok(existsSync(reporter));
  assert.equal(checkTestWiring({ studioRoot }).ok, true);
});

test('empty list of files fails with a named message', () => {
  const result = run({});
  assert.equal(result.status, 1, result.out);
  assert.match(result.out, /executed check: no test files were listed/);
});

test('reporter source has no disables and reads the listed files from argv', () => {
  const source = readFileSync(reporter, 'utf8');
  assert.equal(source.includes('eslint-disable'), false);
  assert.ok(source.includes('process.argv.slice(1)'));
});
