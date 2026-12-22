import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { applyMutation, classify } from '../scripts/mutation-grid-core.mjs';

const scriptsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const reporterPath = join(scriptsDir, 'mutation-grid-reporter.mjs');
const tempRoot = mkdtempSync(join(tmpdir(), 'mutation-grid-test-'));
after(() => rmSync(tempRoot, { recursive: true, force: true }));

const FILE = '/fixture/killer.test.mjs';
const KILLER = { file: FILE, name: 'kills' };
const event = (overrides) => ({
  type: 'test:pass',
  file: FILE,
  name: 'kills',
  skip: false,
  todo: false,
  code: null,
  ...overrides,
});
const assertionFail = event({ type: 'test:fail', code: 'ERR_ASSERTION' });
const passed = event();

const CLASSIFY_CASES = [
  ['assertion failure is KILLED', { events: [assertionFail] }, 'KILLED'],
  ['passing killer SURVIVED', { events: [passed] }, 'SURVIVED'],
  ['missing killer is ERROR', { events: [] }, 'ERROR'],
  ['same name in another file does not match', { events: [{ ...assertionFail, file: '/other.mjs' }] }, 'ERROR'],
  ['duplicate killer is ERROR', { events: [assertionFail, passed] }, 'ERROR'],
  ['skipped killer is ERROR', { events: [event({ skip: true })] }, 'ERROR'],
  ['todo killer is ERROR', { events: [event({ todo: true })] }, 'ERROR'],
  ['non-assertion failure is ERROR', { events: [event({ type: 'test:fail', code: null })] }, 'ERROR'],
  ['hook failure beats an assertion', { events: [event({ type: 'test:fail', code: 'ERR_ASSERTION', failureType: 'hookFailed' })] }, 'ERROR'],
  ['no named killers is ERROR', { killers: [], events: [] }, 'ERROR'],
  ['timeout beats an assertion', { events: [assertionFail], timedOut: true }, 'ERROR'],
  ['signal beats an assertion', { events: [assertionFail], signal: 'SIGKILL' }, 'ERROR'],
  ['load failure beats an assertion', { events: [assertionFail], loadFailed: true }, 'ERROR'],
];

for (const [label, input, expected] of CLASSIFY_CASES) {
  test(`classify: ${label}`, () => {
    assert.equal(classify({ killers: [KILLER], ...input }).verdict, expected);
  });
}

const TWO_KILLERS = [KILLER, { file: FILE, name: 'second' }];
const second = (overrides) => event({ name: 'second', ...overrides });

test('classify: any ERROR among several killers beats an assertion KILLED', () => {
  const failing = { type: 'test:fail', name: 'second', code: null };
  assert.equal(classify({ killers: TWO_KILLERS, events: [assertionFail, second(failing)] }).verdict, 'ERROR');
  assert.equal(classify({ killers: TWO_KILLERS, events: [assertionFail] }).verdict, 'ERROR');
  assert.equal(classify({ killers: TWO_KILLERS, events: [assertionFail, second({})] }).verdict, 'KILLED');
  assert.equal(classify({ killers: TWO_KILLERS, events: [passed, second({})] }).verdict, 'SURVIVED');
});

test('applyMutation replaces the one anchor and keeps $ literal', () => {
  assert.equal(applyMutation('x = 1;', { find: '1', replace: '$&$1$$' }), 'x = $&$1$$;');
  assert.equal(applyMutation('a.b(c)', { find: 'a.b', replace: 'z' }), 'z(c)');
});

test('applyMutation refuses a missing, doubled or empty anchor', () => {
  assert.throws(() => applyMutation('abc', { find: 'x', replace: 'y' }), /found 0 times/);
  assert.throws(() => applyMutation('aa', { find: 'a', replace: 'b' }), /found 2 times/);
  assert.throws(() => applyMutation('abc', { find: '', replace: 'y' }), /non-empty/);
  assert.throws(() => applyMutation('aaa', { find: 'aa', replace: 'b' }), /overlaps itself/);
});

test('real node run: reporter event shape feeds classify', () => {
  const dir = mkdtempSync(join(tempRoot, 'run-'));
  const file = join(dir, 'probe.test.mjs');
  writeFileSync(
    file,
    [
      "import assert from 'node:assert/strict';",
      "import { describe, before, test } from 'node:test';",
      "test('passes', () => {});",
      "test('kills', () => assert.equal(1, 2));",
      "test('throws', () => { throw new TypeError('boom'); });",
      "test.skip('skipped', () => {});",
      "test.todo('todo', () => {});",
      "test('todo-empty', { todo: '' }, () => assert.equal(1, 2));",
      "test('skip-empty', (t) => t.skip(''));",
      "describe('hooked', () => { before(() => assert.equal(1, 2)); test('under-hook', () => {}); });",
      '',
    ].join('\n'),
  );
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(
    process.execPath,
    ['--test', `--test-reporter=${reporterPath}`, '--test-reporter-destination=stdout', file],
    { encoding: 'utf8', env, timeout: 60000 },
  );
  const events = run.stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const real = realpathSync(file);
  const verdictOf = (name) => classify({ killers: [{ file: real, name }], events }).verdict;
  assert.equal(events.find((e) => e.name === 'kills').code, 'ERR_ASSERTION');
  assert.equal(verdictOf('kills'), 'KILLED');
  assert.equal(verdictOf('passes'), 'SURVIVED');
  assert.equal(verdictOf('throws'), 'ERROR');
  assert.equal(verdictOf('skipped'), 'ERROR');
  assert.equal(verdictOf('todo'), 'ERROR');
  assert.equal(verdictOf('todo-empty'), 'ERROR');
  assert.equal(verdictOf('skip-empty'), 'ERROR');
  assert.equal(verdictOf('hooked'), 'ERROR');
});
