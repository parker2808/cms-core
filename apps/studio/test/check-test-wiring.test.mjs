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
  studioRootFromImportMeta,
  TYPECHECK_TRAPS_EXPECTED,
} from '../scripts/check-test-wiring.mjs';

const studioRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const unitDefault = ['test/alpha.test.ts', 'test/beta.test.mjs'];
const intDefault = ['test/gamma-integration.test.ts'];
const fixtureBases = [];

function scripts(unit, integration) {
  return {
    test: `node scripts/check-test-wiring.mjs && node --experimental-strip-types --test ${unit.join(' ')}`,
    'test:integration': `node --experimental-strip-types --test --test-concurrency=1 --test-timeout=180000 ${integration.join(' ')}`,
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
  return root;
}

after(() => {
  for (const base of fixtureBases) rmSync(base, { recursive: true, force: true });
});

function failContains(root, needle) {
  const result = checkTestWiring({ studioRoot: root });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes(needle)), result.errors.join('; '));
}

const defaultTestScript = scripts(unitDefault, intDefault).test;

test('positive control passes', () => {
  const root = fixture({ diskTracksLists: true });
  const result = checkTestWiring({ studioRoot: root });
  assert.equal(result.ok, true);
  assert.deepEqual(result.counts, { test: 2, 'test:integration': 1 });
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
        'node scripts/check-test-wiring.mjs && node --experimental-strip-types --test test/alpha.test.ts  test/beta.test.mjs',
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
];

for (const [name, spec, needle] of mutantRows) {
  test(`mutant ${name}`, () => failContains(fixture(spec), needle));
}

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