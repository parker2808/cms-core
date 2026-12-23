import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { rowVerdict, runGrid } from '../scripts/mutation-grid.mjs';
import { applyMutation, classify } from '../scripts/mutation-grid-core.mjs';
import { createSandbox, runBaseline, runMutant, writeGuarded } from '../scripts/mutation-grid-sandbox.mjs';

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

// Sandbox tests. Fixtures and killers are generated under tempRoot, never committed.
const TARGET = 'apps/studio/src/target.mjs';
const SB_KILLER = { file: 'apps/studio/test/killer.test.mjs', name: 'kills' };
const MUTANT = { file: TARGET, find: 'value = 1', replace: 'value = 2' };
const killerBody = (expected, setup = '') => [
  "import assert from 'node:assert/strict';",
  "import { test } from 'node:test';",
  "import { value } from '../src/target.mjs';",
  setup,
  `test('kills', () => assert.equal(value, ${expected}));`,
  '',
].join('\n');
function fixture(killerSource) {
  const dir = mkdtempSync(join(tempRoot, 'fixture-'));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'src', 'target.mjs'), 'export const value = 1;\n');
  writeFileSync(join(dir, 'test', 'killer.test.mjs'), killerSource);
  writeFileSync(join(dir, '.env'), 'SECRET=1\n');
  return dir;
}

test('spawn: a true kill is KILLED, with git status run at killer import', async () => {
  const setup = "import { execFileSync } from 'node:child_process';\nexecFileSync('git', ['status'], { stdio: 'ignore' });";
  const sandbox = createSandbox({ source: fixture(killerBody(1, setup)) });
  try {
    await runBaseline(sandbox, [SB_KILLER], 60000);
    const result = await runMutant(sandbox, { ...MUTANT, killers: [SB_KILLER], timeoutMs: 60000 });
    assert.equal(result.verdict, 'KILLED');
    assert.equal(readFileSync(join(sandbox.root, TARGET), 'utf8'), 'export const value = 1;\n');
  } finally {
    sandbox.cleanup();
  }
});

async function assertGone(pid) {
  for (let i = 0; i < 50; i++) {
    try { process.kill(pid, 0); } catch (err) { if (err.code === 'ESRCH') return; throw err; }
    await sleep(100);
  }
  assert.fail(`process ${pid} survived the timeout`);
}

test('spawn: a hanging killer is ERROR at an injected timeout and its process group is gone', async () => {
  const pidFile = join(tempRoot, 'hang.pid');
  const hang = [
    "import { writeFileSync } from 'node:fs';",
    "import { test } from 'node:test';",
    `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
    "test('kills', () => new Promise(() => setInterval(() => {}, 1000)));",
    '',
  ].join('\n');
  const sandbox = createSandbox({ source: fixture(hang) });
  let pid = 0;
  try {
    const result = await runMutant(sandbox, { ...MUTANT, killers: [SB_KILLER], timeoutMs: 5000 });
    pid = Number(readFileSync(pidFile, 'utf8'));
    assert.equal(result.verdict, 'ERROR');
    assert.equal(result.reason, 'timeout, signal or load failure');
    await assertGone(pid);
  } finally {
    sandbox.cleanup();
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  }
});

test('createSandbox removes its partial root when setup fails', () => {
  const setupTmp = mkdtempSync(join(tempRoot, 'setup-tmp-'));
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = setupTmp;
  try {
    assert.throws(() => createSandbox({ source: join(tempRoot, 'no-such-source') }));
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
  }
  assert.deepEqual(readdirSync(setupTmp), []);
});

test('spawn: a red baseline stops the run; .env is absent from the copy and the sandbox is removed', async () => {
  const sandbox = createSandbox({ source: fixture(killerBody(2)) });
  try {
    assert.equal(existsSync(join(sandbox.studioDir, '.env')), false);
    await assert.rejects(runBaseline(sandbox, [SB_KILLER], 60000), /baseline is not green/);
  } finally {
    sandbox.cleanup();
  }
  assert.equal(existsSync(sandbox.root), false);
});

test('writeGuarded refuses a symlink and never writes through it', () => {
  const root = mkdtempSync(join(tempRoot, 'guard-'));
  const sandbox = { root, realRoot: realpathSync(root) };
  mkdirSync(join(root, 'apps'));
  const outside = join(tempRoot, 'outside.txt');
  writeFileSync(outside, 'keep');
  symlinkSync(outside, join(root, 'apps', 'linked.txt'));
  assert.throws(() => writeGuarded(sandbox, 'apps/linked.txt', 'x'), /non-regular/);
  assert.equal(readFileSync(outside, 'utf8'), 'keep');
});

test('writeGuarded refuses a regular file reached through a symlinked directory', () => {
  const root = mkdtempSync(join(tempRoot, 'guard-dir-'));
  const sandbox = { root, realRoot: realpathSync(root) };
  const outsideDir = mkdtempSync(join(tempRoot, 'outside-dir-'));
  mkdirSync(join(root, 'apps'));
  symlinkSync(outsideDir, join(root, 'apps', 'linkdir'), 'dir');
  writeFileSync(join(outsideDir, 'victim.txt'), 'keep');
  assert.throws(() => writeGuarded(sandbox, 'apps/linkdir/victim.txt', 'x'), /outside sandbox/);
  assert.equal(readFileSync(join(outsideDir, 'victim.txt'), 'utf8'), 'keep');
});

// K3c orchestration: synthetic matrix, injected runner and clock; no process is spawned.
const ONE = { id: 'R01a', file: 'src/a.ts', find: 'x', replace: 'y', killers: [{ file: 'test/a.test.ts', name: 'k' }] };
const MATRIX = {
  rows: [
    { id: 'R01', lane: 'node-test', mutants: [ONE] },
    { id: 'R02', lane: 'none', mutants: [] },
    { id: 'R08', lane: 'tsc-traps', mutants: [{ id: 'R08a', file: 'src/b.ts', find: 'x', replace: 'y', killers: [{ file: 'test/types/t.ts' }] }] },
  ],
};
const KILLED_RESULT = { verdict: 'KILLED', reason: 'named killer failed by assertion' };
const gridRun = (overrides = {}, runner = {}) => runGrid({
  matrix: MATRIX, sandbox: {}, validate: () => {}, now: () => 0,
  runner: { baseline: async () => {}, mutant: async () => KILLED_RESULT, ...runner },
  ...overrides,
});

test('grid: all KILLED; R02 is NOT-PROVEN and the tsc-traps row is NOT-IN-GRID', async () => {
  const res = await gridRun();
  assert.equal(res.fatal, null);
  assert.deepEqual(res.rows.map((r) => r.verdict), ['KILLED', 'NOT-PROVEN', 'NOT-IN-GRID(tsc-traps)']);
  assert.deepEqual(res.mutants.map((m) => m.verdict), ['KILLED']);
});

test('grid: rowVerdict gives the worst mutant; no mutants is ERROR', () => {
  assert.equal(rowVerdict({ lane: 'node-test' }, [{ verdict: 'KILLED' }, { verdict: 'SURVIVED' }, { verdict: 'ERROR' }]), 'ERROR');
  assert.equal(rowVerdict({ lane: 'node-test' }, [{ verdict: 'KILLED' }, { verdict: 'SURVIVED' }]), 'SURVIVED');
  assert.equal(rowVerdict({ lane: 'node-test' }, []), 'ERROR');
  assert.equal(rowVerdict({ lane: 'tidb-integration' }, []), 'NOT-IN-GRID(tidb-integration)');
});

test('grid: a survivor sets its row and mutant to SURVIVED', async () => {
  const res = await gridRun({}, { mutant: async () => ({ verdict: 'SURVIVED', reason: 'all named killers passed' }) });
  assert.equal(res.rows[0].verdict, 'SURVIVED');
  assert.equal(res.mutants[0].verdict, 'SURVIVED');
});

test('grid: a mutant run that throws (anchor missing) is ERROR with its reason', async () => {
  const res = await gridRun({}, { mutant: async () => { throw new Error('mutation anchor found 0 times'); } });
  assert.equal(res.mutants[0].verdict, 'ERROR');
  assert.match(res.mutants[0].reason, /found 0 times/);
});

test('grid: a K2 validator failure stops before the baseline and any mutant', async () => {
  let ran = false;
  const res = await gridRun(
    { validate: () => { throw new Error('check-proof-matrix: bad anchor'); } },
    { baseline: async () => { ran = true; }, mutant: async () => { ran = true; return KILLED_RESULT; } },
  );
  assert.match(res.fatal, /K2 validator: check-proof-matrix: bad anchor/);
  assert.equal(ran, false);
});

test('grid: a red baseline stops the run before any mutant', async () => {
  let mutants = 0;
  const res = await gridRun({}, {
    baseline: async () => { throw new Error('baseline is not green: killer not run'); },
    mutant: async () => { mutants += 1; return KILLED_RESULT; },
  });
  assert.match(res.fatal, /baseline is not green/);
  assert.equal(mutants, 0);
});

test('grid: each mutant gets min(60 s, remaining budget); past 300 s it is ERROR', async () => {
  let t = 0;
  const timeouts = [];
  const matrix = { rows: [{ id: 'R01', lane: 'node-test', mutants: [ONE, { ...ONE, id: 'R01b', replace: 'z' }] }] };
  const res = await runGrid({
    matrix, sandbox: {}, validate: () => {}, now: () => t, budgetMs: 100, maxMs: 60,
    runner: {
      baseline: async () => {},
      mutant: async (_sandbox, { timeoutMs }) => { timeouts.push(timeoutMs); t += 100; return KILLED_RESULT; },
    },
  });
  assert.deepEqual(timeouts, [60]);
  assert.deepEqual(res.mutants.map((m) => m.verdict), ['KILLED', 'ERROR']);
  assert.equal(res.mutants[1].reason, 'budget exhausted');
  assert.equal(res.rows[0].verdict, 'ERROR');
});

test('grid: mutant and killer paths are prefixed with apps/studio/ for the sandbox root', async () => {
  let seen;
  await gridRun({}, { mutant: async (_sandbox, args) => { seen = args; return KILLED_RESULT; } });
  assert.equal(seen.file, 'apps/studio/src/a.ts');
  assert.deepEqual(seen.killers, [{ file: 'apps/studio/test/a.test.ts', name: 'k' }]);
});
