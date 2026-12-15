import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';

import {
  checkTestWiring,
  studioRootFromImportMeta,
  TYPECHECK_TRAPS_EXPECTED,
} from '../scripts/check-test-wiring.mjs';

const studioRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const unitDefault = ['test/alpha.test.ts', 'test/beta.test.mjs'];
const intDefault = ['test/gamma-integration.test.ts'];

function scripts(unit, integration) {
  return {
    test: `node scripts/check-test-wiring.mjs && node --experimental-strip-types --test ${unit.join(' ')}`,
    'test:integration': `node --experimental-strip-types --test --test-concurrency=1 --test-timeout=180000 ${integration.join(' ')}`,
    'typecheck:traps': TYPECHECK_TRAPS_EXPECTED,
  };
}

function fixture(spec) {
  const root = mkdtempSync(join(tmpdir(), 'studio-wiring-'));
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

function failContains(root, needle) {
  const result = checkTestWiring({ studioRoot: root });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((line) => line.includes(needle)), result.errors.join('; '));
}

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
  ['M6', { integration: ['test/alpha.test.ts', ...intDefault] }, 'test listed in both test and test:integration: test/alpha.test.ts'],
  ['M7', { unit: [...unitDefault, 'test/fixtures/helper.ts'] }, 'invalid runner token test/fixtures/helper.ts'],
  ['M8', { disk: [...unitDefault, ...intDefault, 'test/nested/deep.test.ts'], diskTracksLists: true }, 'nested test file not allowed: test/nested/deep.test.ts'],
  ['M9-absent', { testScript: `node --experimental-strip-types --test ${unitDefault.join(' ')}` }, 'check-test-wiring must be listed'],
  ['M9-not-first', { testScript: `node --experimental-strip-types --test ${unitDefault.join(' ')} && node scripts/check-test-wiring.mjs` }, 'must be the first command'],
  ['M9-hash', { testScript: `# ${scripts(unitDefault, intDefault).test}` }, 'must not be commented out'],
  ['M9-echo', { testScript: `echo ${scripts(unitDefault, intDefault).test}` }, 'must not be prefixed with echo'],
  ['M9-true-or', { testScript: `true || ${scripts(unitDefault, intDefault).test}` }, 'must not be prefixed with true ||'],
  ['M9-or-true', { testScript: `${scripts(unitDefault, intDefault).test} || true` }, 'must not be suffixed with || true'],
  ['M12-traps', { traps: 'node scripts/studio-traps-typecheck-guard.mjs' }, 'typecheck:traps must match'],
  ['M12-guard-missing', { skipGuard: true }, 'studio-traps-typecheck-guard.mjs must exist'],
  ['M13-empty-discovery', { disk: [] }, 'no test/*.test.* files discovered'],
  ['M14-unit-no-test', { testScript: `node scripts/check-test-wiring.mjs && node --experimental-strip-types ${unitDefault.join(' ')}` }, 'missing --test flag'],
  ['M14-unit-no-strip', { testScript: `node scripts/check-test-wiring.mjs && node --test ${unitDefault.join(' ')}` }, 'missing --experimental-strip-types flag'],
  ['M14-int-concurrency', { integrationScript: `node --experimental-strip-types --test --test-timeout=180000 ${intDefault.join(' ')}` }, 'missing --test-concurrency=1'],
  ['M14-int-timeout', { integrationScript: `node --experimental-strip-types --test --test-concurrency=1 ${intDefault.join(' ')}` }, 'missing --test-timeout=180000'],
  ['M16', { disk: [...unitDefault, ...intDefault, 'test/legacy.test.js'], diskTracksLists: true }, 'unsupported test extension: test/legacy.test.js'],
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