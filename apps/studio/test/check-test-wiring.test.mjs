import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';

import {
  checkTestWiring,
  ROOT_SCRIPT_STUDIO_TEST,
  ROOT_SCRIPT_STUDIO_TEST_INTEGRATION,
  ROOT_SCRIPT_STUDIO_TYPECHECK_TRAPS,
  studioRootFromImportMeta,
  TYPECHECK_TRAPS_EXPECTED,
  WORKFLOW_RUN_STUDIO_TEST,
  WORKFLOW_RUN_STUDIO_TEST_INTEGRATION,
  WORKFLOW_RUN_STUDIO_TYPECHECK_TRAPS,
} from '../scripts/check-test-wiring.mjs';

const studioRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const unitDefault = ['test/alpha.test.ts', 'test/beta.test.mjs'];
const intDefault = ['test/gamma-integration.test.ts'];
const fixtureBases = [];

const DETECT_STEP = '      - name: Detect studio-relevant paths\n        run: echo detect';
const GATE_TRAP_STEP = `      - name: Studio typecheck traps\n        ${WORKFLOW_RUN_STUDIO_TYPECHECK_TRAPS}`;
const GATE_UNIT_STEP = `      - name: Studio unit tests\n        ${WORKFLOW_RUN_STUDIO_TEST}`;
const GATE_INT_STEP = `      - name: Studio integration\n        ${WORKFLOW_RUN_STUDIO_TEST_INTEGRATION}`;

function baseWorkflow() {
  return `name: fixture-studio-gate
on:
  pull_request:
jobs:
  changes:
    runs-on: ubuntu-latest
    steps:
${DETECT_STEP}
  gate:
    runs-on: ubuntu-latest
    steps:
${GATE_TRAP_STEP}
${GATE_UNIT_STEP}
${GATE_INT_STEP}
`;
}

const REINDENT_MAP = new Map([
  [2, 4],
  [4, 6],
  [6, 12],
  [8, 14],
]);

function reindentWorkflow(workflow) {
  return workflow.replace(/^( *)(.*)$/gm, (_, spaces, rest) => {
    const mapped = REINDENT_MAP.get(spaces.length);
    return `${' '.repeat(mapped ?? spaces.length)}${rest}`;
  });
}

function defaultRootScripts() {
  return {
    'studio:typecheck:traps': ROOT_SCRIPT_STUDIO_TYPECHECK_TRAPS,
    'studio:test': ROOT_SCRIPT_STUDIO_TEST,
    'studio:test:integration': ROOT_SCRIPT_STUDIO_TEST_INTEGRATION,
  };
}

const TEST_RUNNER =
  'node --experimental-strip-types --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./scripts/executed-tests-reporter.mjs --test-reporter-destination=stdout';
const INTEGRATION_RUNNER = `${TEST_RUNNER} --test-concurrency=1 --test-timeout=180000`;

function scripts(unit, integration) {
  return {
    test: `node scripts/check-test-wiring.mjs && ${TEST_RUNNER} ${unit.join(' ')}`,
    'test:integration': `${INTEGRATION_RUNNER} ${integration.join(' ')}`,
    'typecheck:traps': TYPECHECK_TRAPS_EXPECTED,
  };
}

function fixture(spec) {
  const base = mkdtempSync(join(tmpdir(), 'studio-wiring-'));
  fixtureBases.push(base);
  const root = join(base, 'apps', 'studio');
  const unit = spec.unit ?? unitDefault;
  const integration = spec.integration ?? intDefault;
  const disk =
    spec.disk ??
    (spec.diskTracksLists ? [...unit, ...integration] : [...unitDefault, ...intDefault]);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  copyFileSync(join(studioRoot, 'scripts/check-test-wiring.mjs'), join(root, 'scripts/check-test-wiring.mjs'));
  if (!spec.skipGuard) {
    copyFileSync(
      join(studioRoot, 'scripts/studio-traps-typecheck-guard.mjs'),
      join(root, 'scripts/studio-traps-typecheck-guard.mjs'),
    );
  }
  if (!spec.skipReporter) {
    copyFileSync(
      join(studioRoot, 'scripts/executed-tests-reporter.mjs'),
      join(root, 'scripts/executed-tests-reporter.mjs'),
    );
  }
  const body = scripts(unit, integration);
  if (spec.testScript) body.test = spec.testScript;
  if (spec.integrationScript) body['test:integration'] = spec.integrationScript;
  if (spec.traps) body['typecheck:traps'] = spec.traps;
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture-studio', scripts: body }));
  for (const rel of disk) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, 'export {};\n');
  }
  if (!spec.skipRootPackage) {
    const rootScripts = { ...defaultRootScripts(), ...spec.rootScripts };
    for (const key of spec.omitRootScript ?? []) delete rootScripts[key];
    writeFileSync(join(base, 'package.json'), JSON.stringify({ name: 'fixture-root', scripts: rootScripts }));
  }
  if (!spec.skipWorkflow) {
    const wfDir = join(base, '.github', 'workflows');
    mkdirSync(wfDir, { recursive: true });
    writeFileSync(join(wfDir, 'studio-gate.yml'), spec.workflow ?? baseWorkflow());
  }
  return root;
}

function workflowMutant(id) {
  const w = baseWorkflow();
  switch (id) {
    case 'M21':
      return w.replace(`${GATE_UNIT_STEP}\n`, '');
    case 'M22':
      return w.replace(`${GATE_INT_STEP}\n`, '');
    case 'M23':
      return w.replace(`${GATE_TRAP_STEP}\n`, '');
    case 'M24':
      return w.replace(WORKFLOW_RUN_STUDIO_TEST, `${WORKFLOW_RUN_STUDIO_TEST} --silent`);
    case 'M25':
      return w.replace(WORKFLOW_RUN_STUDIO_TEST, `${WORKFLOW_RUN_STUDIO_TEST} || true`);
    case 'M26':
      return w.replace(`${GATE_UNIT_STEP}\n`, `        # ${WORKFLOW_RUN_STUDIO_TEST}\n`);
    case 'M27':
      return `${w}      - name: dup\n        ${WORKFLOW_RUN_STUDIO_TEST}\n`;
    case 'M30':
      return w.replace(
        GATE_TRAP_STEP,
        `      - name: Studio typecheck traps\n        if: false\n        ${WORKFLOW_RUN_STUDIO_TYPECHECK_TRAPS}`,
      );
    case 'M30b':
      return w.replace(
        GATE_UNIT_STEP,
        `      - if: false\n        name: Studio unit tests\n        ${WORKFLOW_RUN_STUDIO_TEST}`,
      );
    case 'M30q':
      return w.replace(
        GATE_UNIT_STEP,
        `      - name: Studio unit tests\n        "if": false\n        ${WORKFLOW_RUN_STUDIO_TEST}`,
      );
    case 'M31':
      return w.replace(GATE_UNIT_STEP, `${GATE_UNIT_STEP}\n        continue-on-error: true`);
    case 'M31q':
      return w.replace(
        GATE_UNIT_STEP,
        `      - name: Studio unit tests\n        'continue-on-error': true\n        ${WORKFLOW_RUN_STUDIO_TEST}`,
      );
    case 'M32':
      return w
        .replace(`${GATE_UNIT_STEP}\n`, '')
        .replace(DETECT_STEP, `${DETECT_STEP}\n      - name: moved test\n        ${WORKFLOW_RUN_STUDIO_TEST}`);
    case 'M33':
      return w.replace(
        GATE_UNIT_STEP,
        `      - name: Studio unit tests\n        run: |\n          ${WORKFLOW_RUN_STUDIO_TEST}`,
      );
    case 'M34':
      return w.replace(GATE_UNIT_STEP, `${GATE_UNIT_STEP}\n        shell: 'true {0}'`);
    case 'M35':
      return w.replace(GATE_UNIT_STEP, `${GATE_UNIT_STEP}\n        working-directory: apps/studio`);
    case 'M-matrix':
      return w
        .replace(`${GATE_UNIT_STEP}\n`, '')
        .replace(
          '  gate:\n    runs-on: ubuntu-latest\n    steps:',
          `  gate:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        include:\n          - name: matrix test\n            ${WORKFLOW_RUN_STUDIO_TEST}\n    steps:`,
        );
    case 'M-with-nested':
      return w
        .replace(`${GATE_UNIT_STEP}\n`, '')
        .replace(
          GATE_TRAP_STEP,
          `${GATE_TRAP_STEP}\n      - uses: example/action@v1\n        with:\n          nested:\n            - name: nested\n              ${WORKFLOW_RUN_STUDIO_TEST}`,
        );
    case 'M-jobs':
      return w.replace('jobs:\n', '');
    default:
      throw new Error(id);
  }
}

function compactGateWorkflow() {
  return `name: compact
on:
  pull_request:
jobs:
  changes:
    runs-on: ubuntu-latest
    steps:
${DETECT_STEP}
  gate:
    runs-on: ubuntu-latest
    - name: Studio typecheck traps
      ${WORKFLOW_RUN_STUDIO_TYPECHECK_TRAPS}
    - name: Studio unit tests
      ${WORKFLOW_RUN_STUDIO_TEST}
    - name: Studio integration
      ${WORKFLOW_RUN_STUDIO_TEST_INTEGRATION}
`;
}

after(() => {
  for (const base of fixtureBases) rmSync(base, { recursive: true, force: true });
});

function failContains(root, needle) {
  const result = checkTestWiring({ studioRoot: root });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes(needle)), result.errors.join('; '));
}

function failExactWorkflow(workflow, expectedErrors) {
  assert.notEqual(workflow, baseWorkflow());
  const root = fixture({ diskTracksLists: true, workflow });
  const result = checkTestWiring({ studioRoot: root });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, expectedErrors);
}

const defaultTestScript = scripts(unitDefault, intDefault).test;

test('positive control passes', () => {
  const root = fixture({ diskTracksLists: true });
  const result = checkTestWiring({ studioRoot: root });
  assert.equal(result.ok, true);
  assert.deepEqual(result.counts, { test: 2, 'test:integration': 1 });
});

test('real repo wiring passes', () => {
  assert.equal(checkTestWiring({ studioRoot }).ok, true);
});

test('equality unit: both expected lines and no errors', () => {
  const workflow = baseWorkflow();
  assert.ok(workflow.includes(WORKFLOW_RUN_STUDIO_TEST));
  assert.ok(workflow.includes(WORKFLOW_RUN_STUDIO_TEST_INTEGRATION));
  const result = checkTestWiring({ studioRoot: fixture({ diskTracksLists: true, workflow }) });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
});

test('real package.json lists check first', () => {
  const manifest = JSON.parse(readFileSync(join(studioRoot, 'package.json'), 'utf8'));
  assert.ok(manifest.scripts.test.startsWith('node scripts/check-test-wiring.mjs && '));
});

const mutantRows = [
  ['M1', { unit: ['test/beta.test.mjs'] }, 'on-disk test not listed: test/alpha.test.ts'],
  ['M2', { unit: [...unitDefault, 'test/missing.test.ts'] }, 'listed test missing on disk: test/missing.test.ts'],
  [
    'M2-int-missing',
    {
      integration: [...intDefault, 'test/missing-integration.test.ts'],
      disk: [...unitDefault, ...intDefault],
    },
    'scripts.test:integration: listed test missing on disk: test/missing-integration.test.ts',
  ],
  ['M3', { unit: ['test/alpha.test.ts'] }, 'on-disk test not listed: test/beta.test.mjs'],
  [
    'M4',
    {
      integration: ['test/other-integration.test.ts'],
      disk: [...unitDefault, 'test/gamma-integration.test.ts', 'test/other-integration.test.ts'],
    },
    'on-disk test not listed: test/gamma-integration.test.ts',
  ],
  ['M5', { unit: ['test/alpha.test.ts', 'test/alpha.test.ts', 'test/beta.test.mjs'] }, 'duplicate listed test: test/alpha.test.ts'],
  [
    'M5-int-dup',
    {
      integration: ['test/gamma-integration.test.ts', 'test/gamma-integration.test.ts'],
      diskTracksLists: true,
    },
    'scripts.test:integration: duplicate listed test: test/gamma-integration.test.ts',
  ],
  ['M6', { integration: ['test/alpha.test.ts', ...intDefault] }, 'test listed in both test and test:integration: test/alpha.test.ts'],
  ['M7', { unit: [...unitDefault, 'test/fixtures/helper.ts'] }, 'invalid runner token test/fixtures/helper.ts'],
  [
    'M7-token-dot-slash',
    { unit: ['./test/alpha.test.ts', 'test/beta.test.mjs'], diskTracksLists: true },
    'invalid runner token ./test/alpha.test.ts',
  ],
  [
    'M7-token-tsx',
    { unit: ['test/alpha.test.tsx', 'test/beta.test.mjs'], diskTracksLists: true },
    'invalid runner token test/alpha.test.tsx',
  ],
  [
    'M7-empty-token',
    {
      testScript:
        `node scripts/check-test-wiring.mjs && ${TEST_RUNNER} test/alpha.test.ts  test/beta.test.mjs`,
      diskTracksLists: true,
    },
    'empty token in runner list',
  ],
  ['M8', { disk: [...unitDefault, ...intDefault, 'test/nested/deep.test.ts'], diskTracksLists: true }, 'nested test file not allowed: test/nested/deep.test.ts'],
  ['M9-absent', { testScript: `node --experimental-strip-types --test ${unitDefault.join(' ')}` }, 'check-test-wiring must be listed'],
  ['M9-not-first', { testScript: `node --experimental-strip-types --test ${unitDefault.join(' ')} && node scripts/check-test-wiring.mjs` }, 'must be the first command'],
  ['M9-hash', { testScript: `# ${defaultTestScript}` }, 'must not be commented out'],
  ['M9-echo', { testScript: `echo ${defaultTestScript}` }, 'must not be prefixed with echo'],
  ['M9-true-or', { testScript: `true || ${defaultTestScript}` }, 'must not be prefixed with true ||'],
  ['M9-or-true', { testScript: `${defaultTestScript} || true` }, 'must not be suffixed with || true'],
  ['M9-extra-cmd', { testScript: `${defaultTestScript} && true || exit 0` }, 'exactly two commands joined by &&'],
  ['M12-traps', { traps: 'node scripts/studio-traps-typecheck-guard.mjs' }, 'typecheck:traps must match'],
  ['M12-guard-missing', { skipGuard: true }, 'studio-traps-typecheck-guard.mjs must exist'],
  ['M13-empty-discovery', { disk: [] }, 'no test/*.test.* files discovered'],
  ['M14-unit-no-test', { testScript: `node scripts/check-test-wiring.mjs && node --experimental-strip-types ${unitDefault.join(' ')}` }, 'missing --test flag'],
  ['M14-unit-no-strip', { testScript: `node scripts/check-test-wiring.mjs && node --test ${unitDefault.join(' ')}` }, 'missing --experimental-strip-types flag'],
  ['M14-int-concurrency', { integrationScript: `node --experimental-strip-types --test --test-timeout=180000 ${intDefault.join(' ')}` }, 'missing --test-concurrency=1'],
  ['M14-int-timeout', { integrationScript: `node --experimental-strip-types --test --test-concurrency=1 ${intDefault.join(' ')}` }, 'missing --test-timeout=180000'],
  ['M16-js', { disk: [...unitDefault, ...intDefault, 'test/legacy.test.js'], diskTracksLists: true }, 'unsupported test extension: test/legacy.test.js'],
  [
    'M16-tsx',
    { disk: [...unitDefault, ...intDefault, 'test/legacy.test.tsx'], diskTracksLists: true },
    'unsupported test extension: test/legacy.test.tsx',
  ],
  [
    'M16-mts',
    { disk: [...unitDefault, ...intDefault, 'test/legacy.test.mts'], diskTracksLists: true },
    'unsupported test extension: test/legacy.test.mts',
  ],
  [
    'M16-cjs',
    { disk: [...unitDefault, ...intDefault, 'test/legacy.test.cjs'], diskTracksLists: true },
    'unsupported test extension: test/legacy.test.cjs',
  ],
  [
    'M16-dts',
    { disk: [...unitDefault, ...intDefault, 'test/legacy.test.d.ts'], diskTracksLists: true },
    'unsupported test extension: test/legacy.test.d.ts',
  ],
  ['M18', { rootScripts: { 'studio:test': 'broken' } }, 'root script mismatch: studio:test'],
  ['M18b', { omitRootScript: ['studio:test'] }, 'root script missing: studio:test'],
  ['M19', { rootScripts: { 'studio:test:integration': 'broken' } }, 'root script mismatch: studio:test:integration'],
  ['M20', { rootScripts: { 'studio:typecheck:traps': 'broken' } }, 'root script mismatch: studio:typecheck:traps'],
  ['M20b-missing-file', { skipRootPackage: true }, 'root package.json unreadable'],
  ['M29', { skipWorkflow: true }, 'workflow file missing'],
  [
    'M9-reporter-flags-removed-from-test',
    { testScript: `node scripts/check-test-wiring.mjs && node --experimental-strip-types --test ${unitDefault.join(' ')}` },
    'scripts.test: runner prefix must match',
  ],
  [
    'M10-reporter-flags-removed-from-integration',
    { integrationScript: `node --experimental-strip-types --test --test-concurrency=1 --test-timeout=180000 ${intDefault.join(' ')}` },
    'scripts.test:integration: runner prefix must match',
  ],
  ['M11-reporter-file-missing', { skipReporter: true }, 'scripts/executed-tests-reporter.mjs must exist'],
];

for (const [name, spec, needle] of mutantRows) {
  test(`mutant ${name}`, () => failContains(fixture(spec), needle));
}

test('mutant M21 exact', () => {
  failExactWorkflow(workflowMutant('M21'), [`workflow line missing: ${WORKFLOW_RUN_STUDIO_TEST}`]);
});

test('mutant M24 exact', () => {
  failExactWorkflow(workflowMutant('M24'), [
    `workflow line near miss: ${WORKFLOW_RUN_STUDIO_TEST} --silent`,
  ]);
});

test('mutant M25 exact', () => {
  failExactWorkflow(workflowMutant('M25'), [
    `workflow line near miss: ${WORKFLOW_RUN_STUDIO_TEST} || true`,
  ]);
});

test('mutant M26 exact', () => {
  failExactWorkflow(workflowMutant('M26'), [`workflow line missing: ${WORKFLOW_RUN_STUDIO_TEST}`]);
});

test('mutant M33 exact', () => {
  failExactWorkflow(workflowMutant('M33'), [`workflow line wrong indent: ${WORKFLOW_RUN_STUDIO_TEST}`]);
});

test('mutant M32 exact', () => {
  failExactWorkflow(workflowMutant('M32'), [`workflow line not in job gate: ${WORKFLOW_RUN_STUDIO_TEST}`]);
});

test('mutant M-matrix exact', () => {
  failExactWorkflow(workflowMutant('M-matrix'), [
    `workflow line not a step of job gate: ${WORKFLOW_RUN_STUDIO_TEST}`,
  ]);
});

test('mutant M-with-nested exact', () => {
  failExactWorkflow(workflowMutant('M-with-nested'), [
    `workflow line not a step of job gate: ${WORKFLOW_RUN_STUDIO_TEST}`,
  ]);
});

test('mutant compact gate job', () => {
  const workflow = compactGateWorkflow();
  assert.notEqual(workflow, baseWorkflow());
  const root = fixture({ diskTracksLists: true, workflow });
  const result = checkTestWiring({ studioRoot: root });
  assert.deepEqual(result.errors, [
    `workflow line not a step of job gate: ${WORKFLOW_RUN_STUDIO_TYPECHECK_TRAPS}`,
    `workflow line not a step of job gate: ${WORKFLOW_RUN_STUDIO_TEST}`,
    `workflow line not a step of job gate: ${WORKFLOW_RUN_STUDIO_TEST_INTEGRATION}`,
  ]);
});

const wfMutants = [
  ['M22', 'M22', `workflow line missing: ${WORKFLOW_RUN_STUDIO_TEST_INTEGRATION}`],
  ['M23', 'M23', `workflow line missing: ${WORKFLOW_RUN_STUDIO_TYPECHECK_TRAPS}`],
  ['M27', 'M27', `workflow line duplicated: ${WORKFLOW_RUN_STUDIO_TEST}`],
  ['M30', 'M30', `workflow step has forbidden key if: ${WORKFLOW_RUN_STUDIO_TYPECHECK_TRAPS}`],
  ['M30b', 'M30b', `workflow step has forbidden key if: ${WORKFLOW_RUN_STUDIO_TEST}`],
  ['M30q', 'M30q', `workflow step has forbidden key if: ${WORKFLOW_RUN_STUDIO_TEST}`],
  ['M31', 'M31', `workflow step has forbidden key continue-on-error: ${WORKFLOW_RUN_STUDIO_TEST}`],
  ['M31q', 'M31q', `workflow step has forbidden key continue-on-error: ${WORKFLOW_RUN_STUDIO_TEST}`],
  ['M34', 'M34', `workflow step has forbidden key shell: ${WORKFLOW_RUN_STUDIO_TEST}`],
  ['M35', 'M35', `workflow step has forbidden key working-directory: ${WORKFLOW_RUN_STUDIO_TEST}`],
  ['M-jobs-missing', 'M-jobs', 'workflow jobs section missing'],
];
for (const [name, id, needle] of wfMutants) {
  test(`mutant ${name}`, () => {
    const workflow = workflowMutant(id);
    assert.notEqual(workflow, baseWorkflow());
    failContains(fixture({ diskTracksLists: true, workflow }), needle);
  });
}

test('M20b bad json', () => {
  const root = fixture({ diskTracksLists: true });
  writeFileSync(join(dirname(dirname(root)), 'package.json'), '{');
  failContains(root, 'root package.json unreadable');
});

test('tolerance reindent passes', () => {
  const workflow = reindentWorkflow(baseWorkflow());
  assert.notEqual(workflow, baseWorkflow());
  assert.equal(checkTestWiring({ studioRoot: fixture({ diskTracksLists: true, workflow }) }).ok, true);
});

test('tolerance reordered steps passes', () => {
  const workflow = baseWorkflow().replace(
    `${GATE_TRAP_STEP}\n${GATE_UNIT_STEP}\n${GATE_INT_STEP}`,
    `${GATE_INT_STEP}\n${GATE_TRAP_STEP}\n${GATE_UNIT_STEP}`,
  );
  assert.notEqual(workflow, baseWorkflow());
  assert.equal(checkTestWiring({ studioRoot: fixture({ diskTracksLists: true, workflow }) }).ok, true);
});

test('tolerance extra step keys passes', () => {
  const workflow = baseWorkflow().replace(
    GATE_UNIT_STEP,
    `      - name: Studio unit tests\n        timeout-minutes: 5\n        env:\n          NODE_ENV: test\n        ${WORKFLOW_RUN_STUDIO_TEST}`,
  );
  assert.notEqual(workflow, baseWorkflow());
  assert.equal(checkTestWiring({ studioRoot: fixture({ diskTracksLists: true, workflow }) }).ok, true);
});

test('tolerance steps comment passes', () => {
  const workflow = baseWorkflow().replace(
    '  gate:\n    runs-on: ubuntu-latest\n    steps:',
    '  gate:\n    runs-on: ubuntu-latest\n    steps:   # comment',
  );
  assert.notEqual(workflow, baseWorkflow());
  assert.equal(checkTestWiring({ studioRoot: fixture({ diskTracksLists: true, workflow }) }).ok, true);
});

test('tolerance renamed step and trailing spaces', () => {
  const workflow = baseWorkflow()
    .replace('Studio unit tests', 'Renamed')
    .replace(WORKFLOW_RUN_STUDIO_TEST, `${WORKFLOW_RUN_STUDIO_TEST}   `);
  assert.notEqual(workflow, baseWorkflow());
  assert.equal(checkTestWiring({ studioRoot: fixture({ diskTracksLists: true, workflow }) }).ok, true);
});

test('M15 CLI uses import.meta.url not cwd', () => {
  const root = fixture({ diskTracksLists: true });
  const run = spawnSync(process.execPath, [join(root, 'scripts/check-test-wiring.mjs')], {
    cwd: tmpdir(),
    encoding: 'utf8',
  });
  assert.equal(run.status, 0);
  assert.match(run.stdout, /test files in scripts.test: 2/);
});

test('M17 CLI exits 1 with errors', () => {
  const root = fixture({ unit: ['test/alpha.test.ts'] });
  const run = spawnSync(process.execPath, [join(root, 'scripts/check-test-wiring.mjs')], {
    cwd: tmpdir(),
    encoding: 'utf8',
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /on-disk test not listed: test\/beta\.test\.mjs/);
});

test('studioRootFromImportMeta', () => {
  assert.equal(
    studioRootFromImportMeta(new URL('../scripts/check-test-wiring.mjs', import.meta.url).href),
    studioRoot,
  );
});