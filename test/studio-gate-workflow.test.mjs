import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const workflowPath = join(root, '.github/workflows/studio-gate.yml');
const workflowSource = readFileSync(workflowPath, 'utf8');
const packageSource = readFileSync(join(root, 'package.json'), 'utf8');

const CHECK_ROUTES_STEP = '      - name: Studio check-routes\n        run: pnpm studio:check-routes\n';
const CHECK_ROUTES_HEAD = '      - name: Studio check-routes\n        run: pnpm studio:check-routes';
const PRISMA_VALIDATE_STEP = '      - name: Prisma validate\n        run: pnpm studio:prisma:validate\n';
const STUDIO_CHECK_ROUTES_PKG = '"studio:check-routes": "pnpm --filter @parker2808/cms-studio check:routes"';

function extractMarkedBlock(marker, source = workflowSource) {
  const begin = `# studio-gate-${marker}-begin`;
  const end = `# studio-gate-${marker}-end`;
  const start = source.indexOf(begin);
  const stop = source.indexOf(end);
  assert.notEqual(start, -1, `missing ${begin}`);
  assert.notEqual(stop, -1, `missing ${end}`);
  return source.slice(start + begin.length, stop).trim();
}

const changesScript = extractMarkedBlock('changes');
const resultScript = extractMarkedBlock('result');

function runChangesDetection(cwd, diffBase) {
  const script = [
    'set -euo pipefail',
    'studio=false',
    'workflows=false',
    changesScript,
    'printf "%s\\n%s\\n" "$studio" "$workflows"',
  ].join('\n');
  const stdout = execFileSync('bash', ['-c', script], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, DIFF_BASE: diffBase },
  });
  const [studio, workflows] = stdout.trim().split('\n');
  return { studio, workflows };
}

const gitEnv = {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'commit.gpgsign',
  GIT_CONFIG_VALUE_0: 'false',
};

function initTempRepo(dir) {
  execSync('git init -b main', { cwd: dir, stdio: 'ignore', env: { ...process.env, ...gitEnv } });
  const gitTestEmail = `studio-gate${'@'}users.noreply.invalid`;
  execSync(`git config user.email ${JSON.stringify(gitTestEmail)}`, {
    cwd: dir,
    stdio: 'ignore',
    env: { ...process.env, ...gitEnv },
  });
  execSync('git config user.name "studio-gate"', {
    cwd: dir,
    stdio: 'ignore',
    env: { ...process.env, ...gitEnv },
  });
}

function commitAll(cwd, message) {
  const env = { ...process.env, ...gitEnv };
  execSync('git add -A', { cwd, stdio: 'ignore', env });
  execSync(`git commit -m ${JSON.stringify(message)}`, { cwd, stdio: 'ignore', env });
  return execSync('git rev-parse HEAD', { cwd, encoding: 'utf8', env }).trim();
}

function writeRepoFile(cwd, relativePath, contents) {
  const target = join(cwd, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents, 'utf8');
}

function runResultDecision(env) {
  const script = ['set -euo pipefail', resultScript].join('\n');
  try {
    execFileSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      stdio: 'pipe',
    });
    return 0;
  } catch (error) {
    return error.status ?? 1;
  }
}

function assertStudioGateTidbStructure(source) {
  assert.match(source, /pingcap\/tidb:v8\.5\.[0-9]+@sha256:[0-9a-f]{64}/);
  assert.match(jobSection(source, 'gate'), /pingcap\/tidb:v8\.5\.[0-9]+@sha256:[0-9a-f]{64}/);
  assert.match(source, /docker run/);
  assert.doesNotMatch(source, /^services:\s*$/m);
  const gateSectionForServices =
    source.match(/^\s{2}gate:\n([\s\S]*?)^\s{2}studio-gate-result:/m)?.[1] ?? '';
  assert.doesNotMatch(gateSectionForServices, /^\s{4}services:\s*$/m);

  assert.doesNotMatch(source, /docker run[\s\S]*?--privileged/);
  assert.doesNotMatch(source, /docker run[\s\S]*?--network\s+host/);
  assert.doesNotMatch(source, /network_mode:\s*host/);
  assert.doesNotMatch(source, /docker run[\s\S]*?(?:-v\b|--volume\b|--mount\b)/);

  const startMarker = source.indexOf('# studio-gate-tidb-start-begin');
  const stopMarker = source.indexOf('# studio-gate-tidb-stop-begin');
  assert.ok(startMarker > -1 && stopMarker > startMarker, 'TiDB start must precede cleanup marker');

  const startBlock = extractMarkedBlock('tidb-start', source);
  assert.match(startBlock, /-p "127\.0\.0\.1:0:4000"/);
  assert.doesNotMatch(startBlock, /tidb_bind/);
  assert.match(startBlock, /healthy=0/);
  assert.match(startBlock, /healthy=1/);
  assert.match(startBlock, /if \[ "\$\{healthy\}" -ne 1 \]/);
  assert.match(startBlock, /exit 1/);
  assert.match(source, /STUDIO_TIDB_CONTAINER_NAME: cms-core-studio-gate-tidb-\$\{\{ github\.run_id \}\}/);

  assert.match(source, /name: Stop TiDB container\n {8}if: always\(\)/m);
  assert.match(source, /# studio-gate-tidb-stop-begin[\s\S]*?docker rm -f/m);

  const gateSection =
    source.match(/^\s{2}gate:\n([\s\S]*?)^\s{2}studio-gate-result:/m)?.[1] ?? '';
  assert.match(gateSection, /name: Studio lint/);
  assert.match(gateSection, /name: Prisma validate/);
  assert.match(gateSection, /name: Prisma generate/);
  assert.match(gateSection, /name: Start TiDB container/);
  assert.match(gateSection, /name: Apply migrations from empty database/);
  assert.match(gateSection, /name: Apply migrations from previous main schema/);
  const previousMainBlock = extractMarkedBlock('migrate-previous-main', source);
  assert.match(previousMainBlock, /reset-tidb-database\.mjs/);
  assert.match(gateSection, /name: Studio TiDB integration tests/);
  assert.match(
    gateSection,
    /- name: Studio TiDB integration tests\n {8}timeout-minutes: 10\n {8}env:/,
  );
  assert.match(gateSection, /STUDIO_TIDB_TEST_URL:/);
  assert.match(gateSection, /pnpm studio:test:integration/);
  assert.match(gateSection, /name: Studio production build/);
  const productionBuildStep = gateSection.match(
    /- name: Studio production build\n([\s\S]*?)(?=\n {6}- name:)/,
  )?.[1];
  assert.ok(productionBuildStep, 'Studio production build step body');
  assert.match(productionBuildStep, /VERCEL_ENV: preview/);
  assert.match(productionBuildStep, /vercel-build/);
  assert.doesNotMatch(productionBuildStep, /DATABASE_URL/);
  assert.doesNotMatch(gateSection, /\$\{\{\s*secrets\./);

  const positions = [
    'name: Studio unit tests',
    'name: Studio check-routes',
    'name: Prisma validate',
    'name: Start TiDB container',
    'name: Apply migrations from empty database',
    'name: Apply migrations from previous main schema',
    'name: Studio TiDB integration tests',
    'name: Stop TiDB container',
    'name: Studio production build',
  ].map((label) => gateSection.indexOf(label));
  for (let i = 1; i < positions.length; i += 1) {
    assert.ok(positions[i] > positions[i - 1], `step order at index ${i}`);
  }
}

function assertStudioGateCheckRoutesPins(source, pkgText) {
  const pkg = JSON.parse(pkgText);
  assert.equal(pkg.scripts['studio:check-routes'], 'pnpm --filter @parker2808/cms-studio check:routes', 'check-routes: root studio:check-routes script pin');
  const gateSection = source.match(/^\s{2}gate:\n([\s\S]*?)^\s{2}studio-gate-result:/m)?.[1] ?? '';
  assert.equal((source.match(/- name: Studio check-routes\n/g) ?? []).length, 1, 'check-routes: exactly one Studio check-routes step');
  assert.match(gateSection, /- name: Studio check-routes/, 'check-routes: Studio check-routes step must be in gate job');
  const body = gateSection.match(/- name: Studio check-routes\n([\s\S]*?)(?=\n {6}- name:)/)?.[1];
  assert.ok(body, 'check-routes: Studio check-routes step body present');
  assert.doesNotMatch(body, /\bif:/, 'check-routes: step must not use if');
  assert.doesNotMatch(body, /continue-on-error/, 'check-routes: step must not use continue-on-error');
  assert.equal(body.trim(), 'run: pnpm studio:check-routes', 'check-routes: step run line exact');
  const unitIdx = gateSection.indexOf('name: Studio unit tests');
  const checkIdx = gateSection.indexOf('name: Studio check-routes');
  const prismaIdx = gateSection.indexOf('name: Prisma validate');
  assert.ok(unitIdx > -1 && checkIdx > unitIdx, 'check-routes: Studio check-routes follows Studio unit tests');
  assert.ok(prismaIdx > checkIdx, 'check-routes: Prisma validate follows Studio check-routes');
}

function assertStudioGateWorkflowStructure(source, pkgText = packageSource) {
  assertStudioGateCheckRoutesPins(source, pkgText);
  assertStudioGateTidbStructure(source);
  assert.match(source, /^permissions:\s*\n\s*contents:\s*read/m);
  const jobsSection = source.slice(source.indexOf('jobs:'));
  assert.doesNotMatch(jobsSection, /\n {4}permissions:/);

  assert.match(source, /group: studio-gate-\$\{\{ github\.ref \}\}/);
  assert.match(source, /cancel-in-progress: true/);

  const onSection = source.slice(source.indexOf('on:'), source.indexOf('permissions:'));
  assert.match(onSection, /pull_request:/);
  assert.match(onSection, /push:\s*\n\s*branches: \[main\]/);
  assert.doesNotMatch(onSection, /^\s+paths:/m);

  for (const line of source.split('\n')) {
    const usesMatch = line.match(/^\s*- uses: ([^@\s]+)@([0-9a-f]{40})\b/);
    if (usesMatch) {
      assert.equal(usesMatch[2].length, 40, `unpinned action: ${line.trim()}`);
    }
  }

  const changesTimeout = source.match(/^\s{2}changes:\n[\s\S]*?timeout-minutes: (\d+)/m);
  assert.ok(changesTimeout, 'changes job timeout');
  assert.equal(changesTimeout[1], '10');

  const gateTimeout = source.match(/^\s{2}gate:\n[\s\S]*?timeout-minutes: (\d+)/m);
  assert.ok(gateTimeout, 'gate job timeout');
  assert.equal(gateTimeout[1], '30');

  const resultTimeout = source.match(/^\s{2}studio-gate-result:\n[\s\S]*?timeout-minutes: (\d+)/m);
  assert.ok(resultTimeout, 'studio-gate-result job timeout');
  assert.equal(resultTimeout[1], '10');

  assert.match(jobSection(source, 'studio-gate-result'), /^ {4}needs: \[changes, gate, e2e\]$/m);
  assert.match(jobSection(source, 'studio-gate-result'), /^ {4}if: always\(\)$/m);
  assert.match(jobSection(source, 'gate'), /^ {4}if: needs\.changes\.outputs\.studio == 'true'$/m);

  const checkoutUses = [...source.matchAll(/actions\/checkout@[0-9a-f]{40}[^\n]*/g)];
  assert.equal(checkoutUses.length, 3, 'expected three checkout steps');
  for (const match of checkoutUses) {
    const slice = source.slice(match.index, match.index + 400);
    assert.match(slice, /persist-credentials: false/);
  }
}

function assertStructureMutationThrows(mutator, label) {
  const mutant = mutator(workflowSource);
  assert.throws(() => assertStudioGateWorkflowStructure(mutant), label);
}

function assertCheckRoutesMutationThrows(workflowMutator, pkgMutator, pattern) {
  assert.throws(() => assertStudioGateWorkflowStructure(workflowMutator(workflowSource), pkgMutator(packageSource)), pattern);
}

const sameText = (text) => text;

test('studio path detection: docs-only diff yields studio=false', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-gate-'));
  initTempRepo(dir);
  writeFileSync(join(dir, 'README.md'), 'docs\n', 'utf8');
  const base = commitAll(dir, 'base');
  writeRepoFile(dir, 'docs/note.md', 'more docs\n');
  commitAll(dir, 'docs only');
  const { studio, workflows } = runChangesDetection(dir, base);
  assert.equal(studio, 'false');
  assert.equal(workflows, 'false');
});

test('studio path detection: empty DIFF_BASE fails closed with studio=true', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-gate-'));
  initTempRepo(dir);
  writeFileSync(join(dir, 'README.md'), 'docs\n', 'utf8');
  commitAll(dir, 'base');
  const { studio, workflows } = runChangesDetection(dir, '');
  assert.equal(studio, 'true');
  assert.equal(workflows, 'true');
});

test('studio path detection: all-zero DIFF_BASE fails closed with studio=true', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-gate-'));
  initTempRepo(dir);
  writeFileSync(join(dir, 'README.md'), 'docs\n', 'utf8');
  commitAll(dir, 'base');
  const zeroBase = '0'.repeat(40);
  const { studio, workflows } = runChangesDetection(dir, zeroBase);
  assert.equal(studio, 'true');
  assert.equal(workflows, 'true');
});

test('studio path detection: unknown base SHA fails closed with studio=true', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-gate-'));
  initTempRepo(dir);
  writeRepoFile(dir, 'src/unknown-base.ts', 'export {};\n');
  commitAll(dir, 'src touch');
  const unknownBase = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
  const { studio, workflows } = runChangesDetection(dir, unknownBase);
  assert.equal(studio, 'true');
  assert.equal(workflows, 'true');
});

test('studio path detection: rename src to docs yields studio=true', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-gate-'));
  initTempRepo(dir);
  writeRepoFile(dir, 'src/a.ts', 'export {};\n');
  const base = commitAll(dir, 'base');
  mkdirSync(join(dir, 'docs'), { recursive: true });
  const env = { ...process.env, ...gitEnv };
  execSync('git mv src/a.ts docs/a.md', { cwd: dir, stdio: 'ignore', env });
  commitAll(dir, 'rename to docs');
  const { studio } = runChangesDetection(dir, base);
  assert.equal(studio, 'true');
});

test('studio path detection: delete under src yields studio=true', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-gate-'));
  initTempRepo(dir);
  writeRepoFile(dir, 'src/remove-me.ts', 'export {};\n');
  const base = commitAll(dir, 'base');
  rmSync(join(dir, 'src/remove-me.ts'));
  const env = { ...process.env, ...gitEnv };
  execSync('git add -A', { cwd: dir, stdio: 'ignore', env });
  commitAll(dir, 'delete src file');
  const { studio } = runChangesDetection(dir, base);
  assert.equal(studio, 'true');
});

test('studio path detection: non-ASCII path under src yields studio=true', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-gate-'));
  initTempRepo(dir);
  writeFileSync(join(dir, 'README.md'), 'base\n', 'utf8');
  const base = commitAll(dir, 'base');
  writeRepoFile(dir, 'src/caf\u00e9.ts', 'export {};\n');
  commitAll(dir, 'non-ascii path');
  const { studio } = runChangesDetection(dir, base);
  assert.equal(studio, 'true');
});

test('studio path detection: path with spaces under src yields studio=true', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-gate-'));
  initTempRepo(dir);
  writeFileSync(join(dir, 'README.md'), 'base\n', 'utf8');
  const base = commitAll(dir, 'base');
  writeRepoFile(dir, 'src/my file.ts', 'export {};\n');
  commitAll(dir, 'spaced path');
  const { studio } = runChangesDetection(dir, base);
  assert.equal(studio, 'true');
});

test('studio path detection: push-to-main parent commit diff', () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-gate-'));
  initTempRepo(dir);
  writeFileSync(join(dir, 'README.md'), 'start\n', 'utf8');
  const parent = commitAll(dir, 'parent');
  writeRepoFile(dir, 'src/push-main.ts', 'export {};\n');
  commitAll(dir, 'child on main');
  const { studio } = runChangesDetection(dir, parent);
  assert.equal(studio, 'true');
});

const studioTruePaths = [
  ['apps/studio/app/page.tsx', 'apps/studio'],
  ['packages/builder/src/index.ts', 'packages/builder'],
  ['src/engine.ts', 'src'],
  ['prisma/migrations/0001/migration.sql', 'prisma'],
  ['scripts/check-migrations.mjs', 'scripts'],
  ['package.json', 'package.json'],
  ['pnpm-lock.yaml', 'pnpm-lock.yaml'],
  ['pnpm-workspace.yaml', 'pnpm-workspace.yaml'],
  ['.github/workflows/studio-gate.yml', '.github/workflows'],
  ['prisma.config.ts', 'prisma.config.ts'],
  ['tsup.config.ts', 'tsup.config.ts'],
  ['tsconfig.json', 'tsconfig.json'],
];

for (const [relativePath, label] of studioTruePaths) {
  test(`studio path detection: ${label} change yields studio=true`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-gate-'));
    initTempRepo(dir);
    writeFileSync(join(dir, 'README.md'), 'base\n', 'utf8');
    const base = commitAll(dir, 'base');
    writeRepoFile(dir, relativePath, 'touch\n');
    commitAll(dir, `touch ${label}`);
    const result = runChangesDetection(dir, base);
    assert.equal(result.studio, 'true', relativePath);
    if (relativePath.startsWith('.github/workflows/')) {
      assert.equal(result.workflows, 'true');
    }
  });
}

test('studio-gate-result passes when changes ok, studio=false, gate and e2e skipped', () => {
  assert.equal(
    runResultDecision({
      CHANGES_OUTCOME: 'success',
      STUDIO_FLAG: 'false',
      GATE_OUTCOME: 'skipped',
      E2E_OUTCOME: 'skipped',
    }),
    0,
  );
});

test('studio-gate-result passes when studio=true, gate and e2e succeeded', () => {
  assert.equal(
    runResultDecision({
      CHANGES_OUTCOME: 'success',
      STUDIO_FLAG: 'true',
      GATE_OUTCOME: 'success',
      E2E_OUTCOME: 'success',
    }),
    0,
  );
});

for (const gateOutcome of ['failure', 'cancelled', 'skipped']) {
  test(`studio-gate-result fails when studio=true and gate=${gateOutcome}`, () => {
    assert.notEqual(
      runResultDecision({
        CHANGES_OUTCOME: 'success',
        STUDIO_FLAG: 'true',
        GATE_OUTCOME: gateOutcome,
        E2E_OUTCOME: 'success',
      }),
      0,
    );
  });
}

for (const e2eOutcome of ['failure', 'cancelled', 'skipped', '']) {
  test(`studio-gate-result fails when studio=true, gate succeeded and e2e=${e2eOutcome || 'empty'}`, () => {
    assert.notEqual(
      runResultDecision({
        CHANGES_OUTCOME: 'success',
        STUDIO_FLAG: 'true',
        GATE_OUTCOME: 'success',
        E2E_OUTCOME: e2eOutcome,
      }),
      0,
    );
  });
}

for (const changesOutcome of ['failure', 'cancelled']) {
  test(`studio-gate-result fails closed when changes=${changesOutcome}`, () => {
    assert.notEqual(
      runResultDecision({
        CHANGES_OUTCOME: changesOutcome,
        STUDIO_FLAG: 'false',
        GATE_OUTCOME: 'skipped',
      }),
      0,
    );
  });
}

test('studio-gate-result fails closed on missing outputs', () => {
  assert.notEqual(runResultDecision({ STUDIO_FLAG: 'false' }), 0);
  assert.notEqual(runResultDecision({ CHANGES_OUTCOME: 'success' }), 0);
  assert.notEqual(
    runResultDecision({
      CHANGES_OUTCOME: 'success',
      STUDIO_FLAG: 'true',
    }),
    0,
  );
});

test('studio-gate.yml satisfies plan structural rules', () => {
  assertStudioGateWorkflowStructure(workflowSource);
});

const structureMutations = [
  ['workflow permissions widened', (s) => s.replace('contents: read', 'contents: write')],
  ['job-level permissions added', (s) => s.replace('runs-on: ubuntu-latest\n    timeout-minutes: 10', 'runs-on: ubuntu-latest\n    permissions: contents: write\n    timeout-minutes: 10', 1)],
  ['concurrency group wrong', (s) => s.replace('studio-gate-${{ github.ref }}', 'studio-gate-wrong')],
  ['cancel-in-progress disabled', (s) => s.replace('cancel-in-progress: true', 'cancel-in-progress: false')],
  ['on.paths filter added', (s) => s.replace('on:\n  pull_request:', 'on:\n  pull_request:\n    paths:\n      - docs/**')],
  ['unpinned action ref', (s) => s.replace('@11d5960a326750d5838078e36cf38b85af677262', '@v4')],
  ['changes timeout wrong', (s) => s.replace(/^\s{2}changes:\n([\s\S]*?)timeout-minutes: 10/m, (m) => m.replace('timeout-minutes: 10', 'timeout-minutes: 99'))],
  ['gate timeout wrong', (s) => s.replace(/^\s{2}gate:\n([\s\S]*?)timeout-minutes: 30/m, (m) => m.replace('timeout-minutes: 30', 'timeout-minutes: 99'))],
  ['result timeout wrong', (s) => s.replace(/^\s{2}studio-gate-result:\n([\s\S]*?)timeout-minutes: 10/m, (m) => m.replace('timeout-minutes: 10', 'timeout-minutes: 99'))],
  [
    'studio-gate-result missing always()',
    (s) => s.replace(/(^\s{2}studio-gate-result:\n[\s\S]*?)if: always\(\)/m, '$1if: success()'),
  ],
  ['studio-gate-result needs wrong', (s) => s.replace('needs: [changes, gate, e2e]', 'needs: [changes]')],
  ['gate missing studio if', (s) => s.replace("if: needs.changes.outputs.studio == 'true'", 'if: true')],
  ['checkout persist-credentials missing', (s) => s.replace(/persist-credentials: false\n/g, '')],
  ['TiDB image digest removed', (s) => s.replace(/@sha256:[0-9a-f]{64}/, '')],
  [
    'TiDB cleanup missing always',
    (s) =>
      s.replace(
        /# studio-gate-tidb-stop-begin\n([\s\S]*?)# studio-gate-tidb-stop-end/,
        '# studio-gate-tidb-stop-begin\n          docker rm -f broken\n          # studio-gate-tidb-stop-end',
      ).replace('name: Stop TiDB container\n        if: always()', 'name: Stop TiDB container'),
  ],
  [
    'TiDB gate job services key',
    (s) => s.replace(/^\s{2}gate:\n/m, '  gate:\n    services:\n      tidb:\n        image: x\n'),
  ],
  [
    'TiDB publish not loopback',
    (s) => s.replace('-p "127.0.0.1:0:4000"', '-p 0:4000'),
  ],
  [
    'TiDB publish all interfaces',
    (s) => s.replace('-p "127.0.0.1:0:4000"', '-p "0.0.0.0:0:4000"'),
  ],
  [
    'TiDB previous-main reset missing',
    (s) =>
      s.replace(
        /# studio-gate-migrate-previous-main-begin\n([\s\S]*?)# studio-gate-migrate-previous-main-end/,
        '# studio-gate-migrate-previous-main-begin\n          node apps/studio/scripts/migrate-from-previous-main.mjs\n          # studio-gate-migrate-previous-main-end',
      ),
  ],
  [
    'TiDB health flag missing',
    (s) => s.replace('if [ "${healthy}" -ne 1 ]; then', 'if false; then'),
  ],
  [
    'TiDB unique name missing run id',
    (s) =>
      s.replace(
        /STUDIO_TIDB_CONTAINER_NAME: cms-core-studio-gate-tidb-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/g,
        'STUDIO_TIDB_CONTAINER_NAME: cms-core-studio-gate-tidb-fixed',
      ),
  ],
  ['TiDB integration env missing', (s) => s.replace(/STUDIO_TIDB_TEST_URL:[^\n]+\n/, '')],
  [
    'TiDB integration step timeout missing',
    (s) => s.replace(/\n {8}timeout-minutes: 10\n {8}env:\n {10}STUDIO_TIDB_TEST_URL:/, '\n        env:\n          STUDIO_TIDB_TEST_URL:'),
  ],
  [
    'TiDB integration step missing',
    (s) =>
      s.replace(
        /\n {6}- name: Studio TiDB integration tests[\s\S]*?pnpm studio:test:integration\n/,
        '\n',
      ),
  ],
  ['TiDB docker privileged', (s) => s.replace('docker run -d', 'docker run -d --privileged')],
  [
    'Studio production build uses legacy studio:build',
    (s) => s.replace('pnpm studio:vercel-build', 'pnpm studio:build'),
  ],
  [
    'Studio production build VERCEL_ENV not preview',
    (s) => s.replace('VERCEL_ENV: preview', 'VERCEL_ENV: production'),
  ],
  [
    'Studio production build sets DATABASE_URL',
    (s) =>
      s.replace(
        'VERCEL_ENV: preview\n        run: pnpm studio:vercel-build',
        'VERCEL_ENV: preview\n          DATABASE_URL: mysql://root@localhost/test\n        run: pnpm studio:vercel-build',
      ),
  ],
];

const checkRoutesMutations = [
  ['check-routes step missing', (s) => s.replace(CHECK_ROUTES_STEP, ''), sameText, /exactly one Studio check-routes step/],
  ['check-routes step renamed', (s) => s.replace('Studio check-routes', 'Studio routes check'), sameText, /exactly one Studio check-routes step/],
  ['check-routes step in wrong job', (s) => s.replace(CHECK_ROUTES_STEP, '').replace('\n  gate:\n', `${CHECK_ROUTES_STEP}  gate:\n`), sameText, /must be in gate job/],
  ['check-routes step after Prisma validate', (s) => s.replace(CHECK_ROUTES_STEP, '').replace(PRISMA_VALIDATE_STEP, `${PRISMA_VALIDATE_STEP}${CHECK_ROUTES_STEP}`), sameText, /Prisma validate follows Studio check-routes/],
  ['check-routes step if added', (s) => s.replace(CHECK_ROUTES_HEAD, '      - name: Studio check-routes\n        if: false()\n        run: pnpm studio:check-routes'), sameText, /must not use if/],
  ['check-routes step continue-on-error added', (s) => s.replace(CHECK_ROUTES_HEAD, '      - name: Studio check-routes\n        continue-on-error: true\n        run: pnpm studio:check-routes'), sameText, /must not use continue-on-error/],
  ['check-routes duplicate step', (s) => s.replace(CHECK_ROUTES_STEP, CHECK_ROUTES_STEP + CHECK_ROUTES_STEP), sameText, /exactly one Studio check-routes step/],
  ['check-routes run suffixed || true', (s) => s.replace('run: pnpm studio:check-routes', 'run: pnpm studio:check-routes || true'), sameText, /step run line exact/],
  ['check-routes root script missing', sameText, (text) => { const pkg = JSON.parse(text); const scripts = { ...pkg.scripts }; delete scripts['studio:check-routes']; return `${JSON.stringify({ ...pkg, scripts }, null, 2)}\n`; }, /root studio:check-routes script pin/],
  ['check-routes root script repointed to check:test-wiring', sameText, (text) => text.replace(STUDIO_CHECK_ROUTES_PKG, '"studio:check-routes": "pnpm --filter @parker2808/cms-studio check:test-wiring"'), /root studio:check-routes script pin/],
];

test('migrate-from-previous-main fails closed when DIFF_BASE is missing', () => {
  try {
    execFileSync('node', [join(root, 'apps/studio/scripts/migrate-from-previous-main.mjs')], {
      cwd: root,
      stdio: 'pipe',
      env: {
        ...process.env,
        DATABASE_URL: 'mysql://root@localhost:4000/studio_gate',
        DIFF_BASE: '',
      },
    });
    assert.fail('expected non-zero exit');
  } catch (error) {
    assert.notEqual(error.status ?? 1, 0);
  }
});

for (const [label, mutator] of structureMutations) {
  test(`structural rule detects mutation: ${label}`, () => {
    assertStructureMutationThrows(mutator, label);
  });
}

for (const [label, workflowMutator, pkgMutator, pattern] of checkRoutesMutations) {
  test(`check-routes structural rule detects mutation: ${label}`, () => {
    assertCheckRoutesMutationThrows(workflowMutator, pkgMutator, pattern);
  });
}

test('P10-R7 release-gate.yml matches origin/main byte-for-byte', () => {
  let mainContents;
  try {
    mainContents = execSync('git show origin/main:.github/workflows/release-gate.yml', {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return;
  }
  const local = readFileSync(join(root, '.github/workflows/release-gate.yml'), 'utf8');
  assert.equal(local, mainContents);
});

test('P10-R7 standalone release-gate workflow file is not modified in tree', () => {
  let diff;
  try {
    diff = execSync('git diff origin/main -- .github/workflows/release-gate.yml', {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return;
  }
  assert.equal(diff.trim(), '');
});

// ---- E2 browser harness: job, result wiring, and specs (S4 design Revision 1) ----

const studioRoot = join(root, 'apps/studio');
const e2eFileNames = readdirSync(join(studioRoot, 'e2e')).sort();
const e2eSpecSource = readFileSync(join(studioRoot, 'e2e/smoke.spec.ts'), 'utf8');
const e2eSetupSource = readFileSync(join(studioRoot, 'e2e/global-setup.ts'), 'utf8');
const e2eConfigSource = readFileSync(join(studioRoot, 'playwright.config.ts'), 'utf8');
const studioPackageSource = readFileSync(join(studioRoot, 'package.json'), 'utf8');

const E2E_RUN_COMMAND = 'pnpm --filter @parker2808/cms-studio --fail-if-no-match test:e2e';
const E2E_TITLES = [
  'login page has no axe violations',
  'members page has no axe violations',
  'tokens screen has no axe violations in shared and project views',
  'delivery screen has no axe violations and creates a token shown once',
  'review screen has no axe violations and shows a before and after sample',
  'preview view loads the frame, applies the token sample and reloads a navigated frame',
  'release history screen has no axe violations and shows the empty history',
  'wrong session token returns to login as expired',
  'axe helper rejects an unlabeled control',
];
const FORBIDDEN_E2E_TOKENS = [
  '.skip',
  '.only',
  '.fixme',
  'test.fail',
  'disableRules',
  'withRules',
  '.options(',
  '.exclude(',
  '.include(',
  'grep',
  'testIgnore',
  'passWithNoTests',
  'shard',
];

/** Body text of one job (header line through the line before the next job header, or end of file). */
function jobSection(source, name) {
  const lines = source.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `missing job ${name}`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function jobNames(source) {
  const jobs = source.slice(source.indexOf('\njobs:'));
  return jobs
    .split('\n')
    .filter((line) => /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line))
    .map((line) => line.trim().replace(/:$/, ''));
}

/** Lines of one step, found by its exact quoted name. */
function stepBlock(jobText, name) {
  const lines = jobText.split('\n');
  const start = lines.indexOf(`      - name: "${name}"`);
  assert.notEqual(start, -1, `missing step ${name}`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^ {6}- /.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

/** Trimmed, non-empty lines of a step's run block (`run: |` form only). */
function runBody(stepText) {
  const lines = stepText.split('\n');
  const start = lines.indexOf('        run: |');
  assert.notEqual(start, -1, 'step uses a run block');
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') continue;
    if (!/^ {10}/.test(line)) break;
    body.push(line.trim());
  }
  return body;
}

function titlesOf(spec) {
  return [...spec.matchAll(/^test\('([^']+)'/gm)].map((match) => match[1]);
}

function assertE2eJobStructure(source) {
  assert.equal(jobNames(source).at(-1), 'e2e', 'e2e is the last job');
  const job = jobSection(source, 'e2e');
  assert.match(job, /^ {4}needs: changes$/m, 'e2e needs changes only');
  assert.match(job, /^ {4}if: needs\.changes\.outputs\.studio == 'true'$/m, 'e2e studio if');
  assert.match(job, /^ {4}runs-on: ubuntu-latest$/m, 'e2e runs on a standard runner');
  assert.match(job, /^ {4}timeout-minutes: 20$/m, 'e2e job timeout 20');
  assert.doesNotMatch(job, /^ {4}permissions:/m, 'e2e has no job-level permissions');
  assert.doesNotMatch(job, /continue-on-error/, 'e2e has no continue-on-error');
  for (const name of ['changes', 'gate', 'studio-gate-result', 'e2e']) {
    assert.doesNotMatch(jobSection(source, name), /continue-on-error/, `${name} has no continue-on-error`);
  }
  assert.doesNotMatch(source, /pull_request_target/, 'the workflow never runs on pull_request_target');
  assert.doesNotMatch(job, /^\s*shell:/m, 'e2e sets no shell override');
  assert.doesNotMatch(job, /^ {4}defaults:/m, 'e2e sets no job defaults');
  assert.doesNotMatch(job, /secrets\./, 'e2e reads no secrets');
  assert.doesNotMatch(job, /upload-artifact|actions\/cache@/, 'e2e uploads and caches nothing');
  assert.deepEqual(
    job.split('\n').filter((line) => /^ {8}if:/.test(line)),
    ['        if: always()'],
    'only the TiDB cleanup step has a step-level if',
  );
  assert.match(job, /- name: "E2E: Stop TiDB container"\n {8}if: always\(\)/, 'cleanup runs always');
  for (const line of job.split('\n')) {
    const named = line.match(/^ {6}- name: (.+)$/);
    if (named && named[1].includes(':')) {
      assert.match(named[1], /^".*"$/, `step name with a colon must be quoted: ${named[1]}`);
    }
  }
  for (const line of source.split('\n')) {
    if (/^\s*(- )?uses:/.test(line)) {
      assert.match(line, /uses: [^@\s]+@[0-9a-f]{40}( |$)/, `uses must be a full commit SHA: ${line.trim()}`);
    }
  }
  const allNames = [...source.matchAll(/^ {6}- name: ("?)(.+?)\1$/gm)].map((match) => match[2]);
  assert.equal(new Set(allNames).size, allNames.length, 'step names are distinct');

  assert.match(
    job,
    /- uses: actions\/checkout@[0-9a-f]{40} # actions\/checkout@v4\n {8}with:\n {10}persist-credentials: false\n/,
    'e2e checkout keeps no credentials',
  );
  assert.match(job, /# studio-e2e-tidb-start-begin/);
  assert.match(job, /# studio-e2e-tidb-start-end/);
  assert.match(job, /# studio-e2e-tidb-stop-begin/);
  assert.match(job, /# studio-e2e-tidb-stop-end/);
  assert.match(job, /-p "127\.0\.0\.1:0:4000"/, 'e2e TiDB publishes loopback only');
  assert.match(job, /STUDIO_TIDB_CONTAINER_NAME: cms-core-studio-e2e-tidb-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
  const digest = (text) => text.match(/pingcap\/tidb:v8\.5\.[0-9]+@sha256:[0-9a-f]{64}/)?.[0];
  assert.ok(digest(job), 'e2e TiDB image is pinned by digest');
  assert.equal(digest(job), digest(jobSection(source, 'gate')), 'e2e TiDB digest equals gate digest');

  const install = runBody(stepBlock(job, 'E2E: Install Chromium'));
  assert.deepEqual(install.slice(0, 1), ['set -euo pipefail']);
  assert.ok(install.includes('pnpm --filter @parker2808/cms-studio --fail-if-no-match exec playwright install --with-deps --only-shell chromium'));

  for (const chunk of job.split(/\n(?= {6}- )/).slice(1)) {
    if (!/^ {8}run:/m.test(chunk)) continue;
    assert.match(chunk, /^ {8}run: \|$/m, `e2e run must be a block: ${chunk.split('\n')[0]}`);
    const body = runBody(chunk).join('\n');
    assert.ok(body.startsWith('set -euo pipefail\n') || body === 'set -euo pipefail', `run starts with set -euo pipefail: ${chunk.split('\n')[0]}`);
    assert.doesNotMatch(body, /set \+e|set -x|continue-on-error|\bexit 0\b/, 'run block never disables failure, prints or exits 0');
  }

  const specStep = stepBlock(job, 'E2E: Run browser specs');
  assert.match(specStep, /^ {8}timeout-minutes: 8$/m, 'spec step timeout 8');
  assert.match(specStep, /^ {10}AUTH_GITHUB_ID: ci-dummy$/m);
  assert.match(specStep, /^ {10}AUTH_GITHUB_SECRET: ci-dummy$/m);
  assert.match(specStep, /^ {10}STUDIO_ORIGIN: http:\/\/127\.0\.0\.1:3000$/m);
  assert.match(specStep, /AUTH_SECRET="\$\(openssl rand -hex 32\)"/);
  const specBody = runBody(specStep);
  assert.deepEqual(
    specBody.slice(0, 3),
    ['set -euo pipefail', 'AUTH_SECRET="$(openssl rand -hex 32)"', 'export AUTH_SECRET'],
    'nothing before the test command exits, branches or changes shell',
  );
  assert.equal(specBody.length, 4, 'the test command is the only line after setup');
  assert.equal(specBody.at(-1), E2E_RUN_COMMAND, 'the test command is the last line of the run block');

  const resultJob = jobSection(source, 'studio-gate-result');
  assert.match(resultJob, /^ {4}needs: \[changes, gate, e2e\]$/m, 'result needs e2e');
  assert.match(resultJob, /^ {10}E2E_OUTCOME: \$\{\{ needs\.e2e\.result \}\}$/m, 'result reads e2e outcome');
}

// The whole expectAccessible helper, trimmed line by line. Any added line (a violations filter, a new rule) fails.
const E2E_HELPER_BODY = [
  'const results = await scanWcag(page);',
  'const found = results.violations.map((violation) => ({',
  'id: violation.id,',
  "targets: violation.nodes.map((node) => node.target.join(' ')),",
  '}));',
  "expect(found, 'axe violations (rule id and selector)').toEqual([]);",
  "expect(results.passes.length, 'axe passing checks').toBeGreaterThan(0);",
  'const overflow = await page.evaluate(',
  '() => document.documentElement.scrollWidth - document.documentElement.clientWidth,',
  ');',
  "expect(overflow, 'horizontal overflow at 430 px').toBeLessThanOrEqual(0);",
];

/** Trimmed lines of the expectAccessible helper: from its declaration line to the column-0 closing brace. */
function helperLines(spec) {
  const lines = spec.split('\n');
  const start = lines.findIndex((line) => line.startsWith('async function expectAccessible('));
  assert.notEqual(start, -1, 'missing expectAccessible helper');
  const end = lines.indexOf('}', start);
  assert.notEqual(end, -1, 'unterminated expectAccessible helper');
  return lines.slice(start + 1, end).map((line) => line.trim());
}

function assertE2eSources({ spec, setup, config }) {
  for (const [label, text] of [['smoke.spec.ts', spec], ['global-setup.ts', setup], ['playwright.config.ts', config]]) {
    for (const token of FORBIDDEN_E2E_TOKENS) {
      assert.ok(!text.includes(token), `${label} must not contain ${token}`);
    }
  }
  assert.ok(spec.includes("const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];"), 'five WCAG tags pinned');
  assert.match(spec, /withTags\(WCAG_TAGS\)/);
  assert.ok(spec.includes("  expect(found, 'axe violations (rule id and selector)').toEqual([]);\n"), 'helper asserts no violations');
  assert.ok(spec.includes("  expect(results.passes.length, 'axe passing checks').toBeGreaterThan(0);\n"), 'helper asserts passing checks');
  assert.ok(spec.includes("  expect(overflow, 'horizontal overflow at 430 px').toBeLessThanOrEqual(0);\n"), 'helper asserts no horizontal overflow');
  assert.match(spec, /document\.documentElement\.scrollWidth - document\.documentElement\.clientWidth/);
  assert.match(spec, /const SESSION_COOKIE = 'studio\.session';/);
  assert.deepEqual(helperLines(spec), E2E_HELPER_BODY, 'expectAccessible body is pinned line for line');
  assert.deepEqual(titlesOf(spec), E2E_TITLES, 'exact smoke test titles');
  assert.match(config, /forbidOnly: true,/);
  assert.match(config, /retries: 0,/);
  assert.match(config, /workers: 1,/);
  assert.match(config, /viewport: \{ width: 430, height: 932 \}/);
  assert.match(config, /globalSetup: '\.\/e2e\/global-setup\.ts'/);
  assert.match(config, /reuseExistingServer: false,/, 'the harness never reuses a running server');
  assert.doesNotMatch(config, /reuseExistingServer: true/);
  assert.match(setup, /loopbackHostOf\(databaseUrl\)/);
  assert.match(setup, /export const E2E_DATABASE_NAME = 'studio_gate_e2e';/);
  assert.match(setup, /timezone: 'Z'/);
  assert.match(setup, /const host = loopbackHostOf\(databaseUrl\);/, 'seed host is the loopback guard result');
  assert.match(setup, /^ {4}host,$/m, 'seed connects to the guarded host');
  assert.doesNotMatch(setup, /parsed\.hostname/, 'seed never parses the host a second time');
  assert.match(setup, /if \(parsed\.pathname !== `\/\$\{E2E_DATABASE_NAME\}`\) \{/, 'seed refuses any database other than studio_gate_e2e');
  assert.match(setup, /export const E2E_PROJECT_NAME = 'e2e-project-'\.padEnd\(80, 'x'\);/, 'seeded project name is 80 characters');
  assertE2eSpecBodies(spec);
}

function replaceLast(text, search, replacement) {
  const at = text.lastIndexOf(search);
  assert.notEqual(at, -1, `mutant anchor present: ${search}`);
  return text.slice(0, at) + replacement + text.slice(at + search.length);
}

const e2eStructureMutations = [
  ['e2e dropped from result needs', (s) => s.replace('needs: [changes, gate, e2e]', 'needs: [changes, gate]')],
  ['result ignores e2e outcome', (s) => s.replace('          E2E_OUTCOME: ${{ needs.e2e.result }}\n', '')],
  ['e2e job continue-on-error', (s) => replaceLast(s, 'timeout-minutes: 20\n    steps:', 'timeout-minutes: 20\n    continue-on-error: true\n    steps:')],
  ['e2e job-level permissions', (s) => replaceLast(s, 'timeout-minutes: 20\n    steps:', 'timeout-minutes: 20\n    permissions:\n      contents: write\n    steps:')],
  ['e2e job timeout wrong', (s) => replaceLast(s, 'timeout-minutes: 20', 'timeout-minutes: 99')],
  ['e2e job if removed', (s) => replaceLast(s, "    if: needs.changes.outputs.studio == 'true'", '    if: true')],
  ['e2e reads a secret', (s) => replaceLast(s, 'AUTH_SECRET="$(openssl rand -hex 32)"', 'AUTH_SECRET="${{ secrets.AUTH_SECRET }}"')],
  ['e2e action unpinned', (s) => replaceLast(s, 'pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1', 'pnpm/action-setup@v4')],
  ['e2e TiDB digest drift', (s) => replaceLast(s, '@sha256:df168c764bf2dfdb166dc37a5c3b0e210d29d5f3ab2d33317fd0fdf7b32037f5', `@sha256:${'0'.repeat(64)}`)],
  ['e2e TiDB publish all interfaces', (s) => replaceLast(s, '-p "127.0.0.1:0:4000"', '-p 0:4000')],
  ['e2e step name with colon unquoted', (s) => replaceLast(s, '- name: "E2E: Run browser specs"', '- name: E2E: Run browser specs')],
  ['e2e run without pipefail', (s) => replaceLast(s, '          set -euo pipefail\n          AUTH_SECRET=', '          AUTH_SECRET=')],
  ['e2e test command suffixed || true', (s) => replaceLast(s, E2E_RUN_COMMAND, `${E2E_RUN_COMMAND} || true`)],
  ['e2e test command not last', (s) => replaceLast(s, `${E2E_RUN_COMMAND}\n`, `${E2E_RUN_COMMAND}\n          echo done\n`)],
  ['e2e cleanup not always', (s) => replaceLast(s, 'if: always()', 'if: success()')],
  ['e2e extra step if', (s) => replaceLast(s, '      - name: "E2E: Studio production build"\n', '      - name: "E2E: Studio production build"\n        if: always()\n')],
  ['e2e checkout credentials persisted', (s) => replaceLast(s, 'persist-credentials: false', '')],
];

for (const [label, mutator] of e2eStructureMutations) {
  test(`E2 structural rule detects mutation: ${label}`, () => {
    assert.throws(() => assertE2eJobStructure(mutator(workflowSource)));
  });
}

const e2eSourceMutations = [
  ['WCAG wcag22aa tag dropped', (spec) => spec.replace(", 'wcag22aa'", ''), 'spec'],
  ['axe include scope added', (spec) => spec.replace('new AxeBuilder({ page }).withTags(WCAG_TAGS)', "new AxeBuilder({ page }).include('main').withTags(WCAG_TAGS)"), 'spec'],
  ['test skipped', (spec) => spec.replace("test('login page", "test.skip('login page"), 'spec'],
  ['smoke title renamed', (spec) => spec.replace('axe helper rejects an unlabeled control', 'axe helper accepts controls'), 'spec'],
  ['session cookie renamed', (spec) => spec.replace("const SESSION_COOKIE = 'studio.session';", "const SESSION_COOKIE = 'session';"), 'spec'],
  ['retries raised', (_, __, config) => config.replace('retries: 0,', 'retries: 2,'), 'config'],
  ['viewport wider', (_, __, config) => config.replace('width: 430', 'width: 1280'), 'config'],
  ['grep filter added', (_, __, config) => config.replace('forbidOnly: true,', 'forbidOnly: true,\n  grep: /smoke/,'), 'config'],
  ['loopback guard removed', (_, setup) => setup.replace('loopbackHostOf(databaseUrl)', 'databaseUrl'), 'setup'],
  ['seed database name check removed', (_, setup) => setup.replace(/if \(parsed\.pathname !== .*\) \{/, 'if (false) {'), 'setup'],
  ['seed database name check points elsewhere', (_, setup) => setup.replace(/if \(parsed\.pathname !== .*\) \{/, "if (parsed.pathname !== '/studio_other') {"), 'setup'],
  ['seed host taken from a second parse', (_, setup) => setup.replace('const host = loopbackHostOf(databaseUrl);', 'const host = parsed.hostname;'), 'setup'],
  ['seed connection host taken from a second parse', (_, setup) => setup.replace('    host,\n', '    host: parsed.hostname,\n'), 'setup'],
];

for (const [label, mutator, target] of e2eSourceMutations) {
  test(`E2 source rule detects mutation: ${label}`, () => {
    const sources = { spec: e2eSpecSource, setup: e2eSetupSource, config: e2eConfigSource };
    const mutated = mutator(sources.spec, sources.setup, sources.config);
    const next = { ...sources, [target]: mutated };
    assert.notEqual(mutated, sources[target], `mutation applied: ${label}`);
    assert.throws(() => assertE2eSources(next));
  });
}

test('E2 spec files are exactly smoke.spec.ts plus global setup', () => {
  assert.deepEqual(e2eFileNames, ['global-setup.ts', 'smoke.spec.ts']);
});

test('apps/studio test:e2e is exactly playwright test and no root script name contains e2e', () => {
  assert.equal(JSON.parse(studioPackageSource).scripts['test:e2e'], 'playwright test');
  const rootScripts = Object.keys(JSON.parse(packageSource).scripts);
  assert.deepEqual(rootScripts.filter((name) => name.includes('e2e')), []);
});

test('E2 sources satisfy the harness rules', () => {
  assertE2eSources({ spec: e2eSpecSource, setup: e2eSetupSource, config: e2eConfigSource });
});

// The delivery e2e locates each dialog by the title of its phase. After Create the form title is gone, so the shown
// token is found by "Token created"; a locator on "Create read token" there would match nothing and pass trivially.
test('delivery e2e body names each dialog by its phase title and presses Escape twice with the token shown', () => {
  const start = e2eSpecSource.indexOf("test('delivery screen has no axe violations");
  const end = e2eSpecSource.indexOf("test('review screen has no axe violations");
  assert.ok(start >= 0 && end > start, 'the delivery test sits before the review test');
  const body = e2eSpecSource.slice(start, end);
  const shownPart = body.slice(body.indexOf('const shown ='));
  assert.match(body, /getByRole\('dialog', \{ name: 'Create read token', exact: true \}\)/);
  assert.match(shownPart, /getByRole\('dialog', \{ name: 'Token created', exact: true \}\)/);
  assert.doesNotMatch(shownPart, /'Create read token'/, 'no create-form locator after Create');
  assert.equal(body.match(/keyboard\.press\('Escape'\)/g)?.length, 2, 'two Escape presses with the token shown');
  assert.match(shownPart, /getByRole\('button', \{ name: 'Saved, close', exact: true \}\)/);
  assert.match(body, /locator\('dialog\[open\]'\)\)\.toHaveCount\(0\)/, 'no open dialog after Saved, close');
});

test('studio-gate.yml satisfies the E2 job rules', () => {
  assertE2eJobStructure(workflowSource);
});

// Each smoke test body must keep its scan and its assertions, and must not return early.
const E2E_REQUIRED_BODY = {
  'login page has no axe violations': ['await openLogin(page);', 'await expectAccessible(page);'],
  'members page has no axe violations': [
    'await useSessionCookie(context);',
    "await page.goto('/settings/members');",
    'await expect(page).toHaveURL(/\\/settings\\/members$/);',
    "await expect(page.getByRole('heading', { name: 'Members and permissions' })).toBeVisible();",
    'await expect(table).toContainText(E2E_OWNER_LOGIN);',
    'await expect(table).toContainText(E2E_DISABLED_LOGIN);',
    'await expectAccessible(page);',
  ],
  'tokens screen has no axe violations in shared and project views': [
    'await useSessionCookie(context);',
    "await page.goto('/tokens');",
    'await expect(page).toHaveURL(/\\/tokens$/);',
    "await expect(page.getByRole('heading', { name: 'Theme tokens' })).toBeVisible();",
    "await expect(page.getByRole('navigation', { name: 'Token scope' })).toContainText(E2E_PROJECT_NAME);",
    'await expectAccessible(page);',
    'await page.goto(`/tokens?scope=${E2E_PROJECT_KEY}`);',
    'await expect(page).toHaveURL(/\\/tokens\\?scope=e2e-tokens$/);',
    "const table = page.getByRole('table', { name: `Color tokens, ${E2E_PROJECT_NAME}` });",
    'await expect(table).toContainText(E2E_ACCENT_OVERRIDE);',
    'await expectAccessible(page);',
    "const sample = page.getByRole('region', { name: 'Preview sample' }).locator('.cms-core.studio-token-preview');",
    "const modeGroup = page.getByRole('group', { name: 'Preview mode' });",
    "const widthGroup = page.getByRole('group', { name: 'Preview width' });",
    "expect(await customProperty(sample, '--builder-accent')).toBe(E2E_ACCENT_OVERRIDE);",
    "expect(await customProperty(page.locator('body'), '--builder-accent'), 'Studio keeps the package accent').toBe('#255cce');",
    "const darkToggle = modeGroup.getByRole('button', { name: 'Dark', exact: true });",
    'await expect(async () => {',
    'await darkToggle.click();',
    "await expect(darkToggle).toHaveAttribute('aria-pressed', 'true');",
    '}).toPass();',
    "await expect(sample).toHaveAttribute('data-theme', 'dark');",
    "expect(await customProperty(sample, '--builder-surface')).toBe('#202735');",
    "expect(await customProperty(sample, '--builder-accent')).toBe(E2E_ACCENT_OVERRIDE);",
    "const width1440 = widthGroup.getByRole('button', { name: '1440 px', exact: true });",
    'await expect(async () => {',
    'await width1440.click();',
    "await expect(width1440).toHaveAttribute('aria-pressed', 'true');",
    '}).toPass();',
    "await expect(sample).toHaveCSS('width', '1440px');",
    "expect(overflow, 'horizontal overflow at 430 px with the 1440 sample').toBeLessThanOrEqual(0);",
  ],
  'review screen has no axe violations and shows a before and after sample': [
    'await useSessionCookie(context);',
    "await page.goto('/review');",
    'await expect(page).toHaveURL(/\\/review$/);',
    "await expect(page.getByRole('heading', { name: 'Review and publish' })).toBeVisible();",
    "await expect(page.getByRole('region', { name: 'Changed items' })).toContainText(E2E_PROJECT_KEY);",
    'await expectAccessible(page);',
    'await page.goto(`/review?scope=${E2E_PROJECT_KEY}`);',
    'await expect(page).toHaveURL(/\\/review\\?scope=e2e-tokens$/);',
    "await expect(page.getByRole('navigation', { name: 'Sample scope' })).toContainText(E2E_PROJECT_NAME);",
    "const sampleRegion = page.getByRole('region', { name: 'Before and after sample' });",
    "const afterSample = sampleRegion.locator('.cms-core.studio-review-after');",
    "expect(await customProperty(afterSample, '--builder-accent')).toBe(E2E_ACCENT_OVERRIDE);",
    "const beforeToggle = page.getByRole('group', { name: 'Sample side' }).getByRole('button', { name: 'Before', exact: true });",
    'await expect(async () => {',
    'await beforeToggle.click();',
    "await expect(beforeToggle).toHaveAttribute('aria-pressed', 'true');",
    '}).toPass();',
    "const beforeSample = sampleRegion.locator('.cms-core.studio-review-before');",
    "expect(await customProperty(beforeSample, '--builder-accent')).toBe('#255cce');",
    'await expectAccessible(page);',
  ],
  'release history screen has no axe violations and shows the empty history': [
    'await useSessionCookie(context);',
    "await page.goto('/releases');",
    'await expect(page).toHaveURL(/\\/releases$/);',
    "await expect(page.getByRole('heading', { name: 'Releases', exact: true })).toBeVisible();",
    "await expect(page.getByRole('status')).toContainText('No releases yet');",
    'await expectAccessible(page);',
    "await page.goto('/releases?release=no-such-release');",
    "await expect(page.getByRole('status')).toContainText('was not found');",
    "await expect(page.getByRole('link', { name: 'Back to all releases' })).toBeVisible();",
  ],
  'wrong session token returns to login as expired': [
    "await page.goto('/settings/members');",
    'await expect(page).toHaveURL(/\\/login\\?reason=expired$/);',
  ],
  'preview view loads the frame, applies the token sample and reloads a navigated frame': [
    'await useSessionCookie(context);',
    "await page.goto(`/preview-view?project=${E2E_PROJECT_KEY}`);",
    'await expect(page).toHaveURL(/\\/preview-view\\?project=e2e-tokens$/);',
    "const frame = page.frameLocator(`iframe[title=\"Preview of ${E2E_PROJECT_NAME}\"]`);",
    "await expect(sample).toHaveAttribute('data-theme', 'light');",
    "await expect(primary).toHaveCSS('background-color', 'rgb(29, 79, 184)');",
    "await framed?.goto('about:blank');",
    'await expectAccessible(page);',
  ],
  'axe helper rejects an unlabeled control': [
    'await openLogin(page);',
    'await waitForHydration(page);',
    "expect(results.violations.map((violation) => violation.id)).toEqual(['label']);",
    'await expect(expectAccessible(page)).rejects.toThrow();',
  ],
};

/** Trimmed lines of one smoke test body: from its test( line to the closing column-0 brace. */
function specTestLines(spec, title) {
  const lines = spec.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`test('${title}'`));
  assert.notEqual(start, -1, `missing test ${title}`);
  const end = lines.indexOf('});', start);
  assert.notEqual(end, -1, `unterminated test ${title}`);
  return lines.slice(start + 1, end).map((line) => line.trim());
}

// Required lines must appear in this order, each one after the previous, so a repeated line (two scans) must repeat.
function assertE2eSpecBodies(spec) {
  for (const [title, required] of Object.entries(E2E_REQUIRED_BODY)) {
    const lines = specTestLines(spec, title);
    let cursor = 0;
    for (const line of required) {
      const at = lines.indexOf(line, cursor);
      assert.notEqual(at, -1, `${title}: body must contain ${line}, in order`);
      cursor = at + 1;
    }
    assert.ok(!lines.some((line) => /^return\b/.test(line)), `${title}: no early return`);
  }
}

const e2eBodyMutations = [
  ['login: expectAccessible deleted', (s) => s.replace('  await openLogin(page);\n  await expectAccessible(page);\n', '  await openLogin(page);\n')],
  ['login: early return', (s) => s.replace("test('login page has no axe violations', async ({ page }) => {\n", "test('login page has no axe violations', async ({ page }) => {\n  return;\n")],
  ['members: expectAccessible deleted', (s) => s.replace('  await expect(table).toContainText(E2E_DISABLED_LOGIN);\n  await expectAccessible(page);\n', '  await expect(table).toContainText(E2E_DISABLED_LOGIN);\n')],
  ['members: URL assert deleted', (s) => s.replace('  await expect(page).toHaveURL(/\\/settings\\/members$/);\n', '')],
  ['members: heading assert deleted', (s) => s.replace("  await expect(page.getByRole('heading', { name: 'Members and permissions' })).toBeVisible();\n", '')],
  ['members: owner login assert deleted', (s) => s.replace('  await expect(table).toContainText(E2E_OWNER_LOGIN);\n', '')],
  ['members: early return', (s) => s.replace("test('members page has no axe violations', async ({ context, page }) => {\n", "test('members page has no axe violations', async ({ context, page }) => {\n  return;\n")],
  ['wrong token: URL assert deleted', (s) => s.replace('  await expect(page).toHaveURL(/\\/login\\?reason=expired$/);\n', '')],
  ['wrong token: early return', (s) => s.replace("test('wrong session token returns to login as expired', async ({ context, page }) => {\n", "test('wrong session token returns to login as expired', async ({ context, page }) => {\n  return;\n")],
  ['negative: rejects assert deleted', (s) => s.replace('  await expect(expectAccessible(page)).rejects.toThrow();\n', '')],
  ['negative: label expectation deleted', (s) => s.replace("  expect(results.violations.map((violation) => violation.id)).toEqual(['label']);\n", '')],
  ['negative: early return', (s) => s.replace("test('axe helper rejects an unlabeled control', async ({ page }) => {\n", "test('axe helper rejects an unlabeled control', async ({ page }) => {\n  return;\n")],
  ['helper: passing-check assert deleted', (s) => s.replace("  expect(results.passes.length, 'axe passing checks').toBeGreaterThan(0);\n", '')],
  ['helper: overflow assert deleted', (s) => s.replace("  expect(overflow, 'horizontal overflow at 430 px').toBeLessThanOrEqual(0);\n", '')],
  ['helper: overflow threshold loosened', (s) => s.replace("expect(overflow, 'horizontal overflow at 430 px').toBeLessThanOrEqual(0);", "expect(overflow, 'horizontal overflow at 430 px').toBeLessThanOrEqual(999);")],
  ['helper: violations filter added', (s) => s.replace('const found = results.violations.map(', "const found = results.violations.filter((violation) => violation.impact !== 'minor').map(")],
  ['tokens: shared view expectAccessible deleted', (s) => s.replace("  await expect(page.getByRole('navigation', { name: 'Token scope' })).toContainText(E2E_PROJECT_NAME);\n  await expectAccessible(page);\n", "  await expect(page.getByRole('navigation', { name: 'Token scope' })).toContainText(E2E_PROJECT_NAME);\n")],
  ['tokens: project view expectAccessible deleted', (s) => s.replace('  await expect(table).toContainText(E2E_ACCENT_OVERRIDE);\n  await expectAccessible(page);\n', '  await expect(table).toContainText(E2E_ACCENT_OVERRIDE);\n')],
  ['tokens: override assert deleted', (s) => s.replace('  await expect(table).toContainText(E2E_ACCENT_OVERRIDE);\n', '')],
  ['tokens: project URL assert deleted', (s) => s.replace('  await expect(page).toHaveURL(/\\/tokens\\?scope=e2e-tokens$/);\n', '')],
  ['tokens: early return', (s) => s.replace("test('tokens screen has no axe violations in shared and project views', async ({ context, page }) => {\n", "test('tokens screen has no axe violations in shared and project views', async ({ context, page }) => {\n  return;\n")],
  ['preview: sample locator loses the scope class', (s) => s.replace(".locator('.cms-core.studio-token-preview');", ".locator('.cms-core');")],
  ['preview: sample region renamed', (s) => s.replace("getByRole('region', { name: 'Preview sample' })", "getByRole('region', { name: 'Sample' })")],
  ['preview: light accent assert deleted', (s) => s.replace("  expect(await customProperty(sample, '--builder-accent')).toBe(E2E_ACCENT_OVERRIDE);\n", '')],
  ['preview: body accent assert deleted', (s) => s.replace("  expect(await customProperty(page.locator('body'), '--builder-accent'), 'Studio keeps the package accent').toBe('#255cce');\n", '')],
  ['preview: dark click not retried', (s) => s.replace("  await expect(async () => {\n    await darkToggle.click();\n    await expect(darkToggle).toHaveAttribute('aria-pressed', 'true');\n  }).toPass();\n", "  await darkToggle.click();\n  await expect(darkToggle).toHaveAttribute('aria-pressed', 'true');\n")],
  ['preview: dark click deleted', (s) => s.replace('    await darkToggle.click();\n', '')],
  ['preview: dark pressed check deleted', (s) => s.replace("    await expect(darkToggle).toHaveAttribute('aria-pressed', 'true');\n", '')],
  ['preview: data-theme assert deleted', (s) => s.replace("  await expect(sample).toHaveAttribute('data-theme', 'dark');\n", '')],
  ['preview: dark surface assert deleted', (s) => s.replace("  expect(await customProperty(sample, '--builder-surface')).toBe('#202735');\n", '')],
  ['preview: dark accent assert deleted', (s) => s.replace("  expect(await customProperty(sample, '--builder-surface')).toBe('#202735');\n  expect(await customProperty(sample, '--builder-accent')).toBe(E2E_ACCENT_OVERRIDE);\n", "  expect(await customProperty(sample, '--builder-surface')).toBe('#202735');\n")],
  ['preview: width click deleted', (s) => s.replace('    await width1440.click();\n', '')],
  ['preview: width click not retried', (s) => s.replace("  await expect(async () => {\n    await width1440.click();\n    await expect(width1440).toHaveAttribute('aria-pressed', 'true');\n  }).toPass();\n", "  await width1440.click();\n  await expect(width1440).toHaveAttribute('aria-pressed', 'true');\n")],
  ['preview: width name changed', (s) => s.replace("{ name: '1440 px', exact: true }", "{ name: '1440', exact: true }")],
  ['preview: width assert deleted', (s) => s.replace("  await expect(sample).toHaveCSS('width', '1440px');\n", '')],
  ['preview: overflow assert deleted', (s) => s.replace("  expect(overflow, 'horizontal overflow at 430 px with the 1440 sample').toBeLessThanOrEqual(0);\n", '')],
  ['preview: overflow threshold loosened', (s) => s.replace("with the 1440 sample').toBeLessThanOrEqual(0);", "with the 1440 sample').toBeLessThanOrEqual(999);")],
  ['review: smoke title renamed', (s) => s.replace("test('review screen has no axe violations and shows a before and after sample'", "test('review screen shows a sample'")],
  ['review: first axe scan deleted', (s) => s.replace("  await expect(page.getByRole('region', { name: 'Changed items' })).toContainText(E2E_PROJECT_KEY);\n  await expectAccessible(page);\n", "  await expect(page.getByRole('region', { name: 'Changed items' })).toContainText(E2E_PROJECT_KEY);\n")],
  ['review: final axe scan deleted', (s) => s.replace("toBe('#255cce');\n  await expectAccessible(page);\n", "toBe('#255cce');\n")],
  ['review: early return', (s) => s.replace("test('review screen has no axe violations and shows a before and after sample', async ({ context, page }) => {\n", "test('review screen has no axe violations and shows a before and after sample', async ({ context, page }) => {\n  return;\n")],
  ['review: sample region renamed', (s) => s.replace("const sampleRegion = page.getByRole('region', { name: 'Before and after sample' });", "const sampleRegion = page.getByRole('region', { name: 'Sample' });")],
  ['review: after class lost', (s) => s.replace(".locator('.cms-core.studio-review-after');", ".locator('.cms-core');")],
  ['review: before class lost', (s) => s.replace(".locator('.cms-core.studio-review-before');", ".locator('.cms-core');")],
  ['review: after accent assert deleted', (s) => s.replace("  expect(await customProperty(afterSample, '--builder-accent')).toBe(E2E_ACCENT_OVERRIDE);\n", '')],
  ['review: before package accent assert deleted', (s) => s.replace("  expect(await customProperty(beforeSample, '--builder-accent')).toBe('#255cce');\n", '')],
  ['review: before click not retried', (s) => s.replace("  await expect(async () => {\n    await beforeToggle.click();\n    await expect(beforeToggle).toHaveAttribute('aria-pressed', 'true');\n  }).toPass();\n", "  await beforeToggle.click();\n  await expect(beforeToggle).toHaveAttribute('aria-pressed', 'true');\n")],
  ['review: before click deleted', (s) => s.replace('    await beforeToggle.click();\n', '')],
  ['review: scope link assert deleted', (s) => s.replace("  await expect(page.getByRole('navigation', { name: 'Sample scope' })).toContainText(E2E_PROJECT_NAME);\n", '')],
  ['review: long name check loosened to the key', (s) => s.replace("{ name: 'Sample scope' })).toContainText(E2E_PROJECT_NAME);", "{ name: 'Sample scope' })).toContainText(E2E_PROJECT_KEY);")],
  ['review: scope URL assert deleted', (s) => s.replace("  await expect(page).toHaveURL(/\\/review\\?scope=e2e-tokens$/);\n", '')],
  ['review: changed items assert deleted', (s) => s.replace("  await expect(page.getByRole('region', { name: 'Changed items' })).toContainText(E2E_PROJECT_KEY);\n", '')],
  ['review: accent override assert removed from the after side', (s) => s.replace("  expect(await customProperty(afterSample, '--builder-accent')).toBe(E2E_ACCENT_OVERRIDE);\n", "  expect(await customProperty(afterSample, '--builder-accent')).toBe('#255cce');\n")],
];

for (const [label, mutator] of e2eBodyMutations) {
  test(`E2 test body rule detects mutation: ${label}`, () => {
    const mutated = mutator(e2eSpecSource);
    assert.notEqual(mutated, e2eSpecSource, `mutation applied: ${label}`);
    assert.throws(() => assertE2eSources({ spec: mutated, setup: e2eSetupSource, config: e2eConfigSource }));
  });
}

test('E2 config never reuses a running server', () => {
  const mutated = e2eConfigSource.replace('reuseExistingServer: false,', 'reuseExistingServer: true,');
  assert.notEqual(mutated, e2eConfigSource);
  assert.throws(() => assertE2eSources({ spec: e2eSpecSource, setup: e2eSetupSource, config: mutated }));
});

const e2eProcessMutations = [
  ['e2e spec step shell override', (s) => replaceLast(s, 'timeout-minutes: 8\n', 'timeout-minutes: 8\n        shell: sh\n')],
  ['e2e job defaults override', (s) => replaceLast(s, 'timeout-minutes: 20\n    steps:', 'timeout-minutes: 20\n    defaults:\n      run:\n        shell: bash\n    steps:')],
  ['exit 0 before the test command', (s) => replaceLast(s, '          export AUTH_SECRET\n', '          export AUTH_SECRET\n          exit 0\n')],
  ['exit 0 before the install', (s) => replaceLast(s, 'pnpm install --frozen-lockfile', 'exit 0\n          pnpm install --frozen-lockfile')],
  ['gate continue-on-error', (s) => s.replace('    timeout-minutes: 30\n    steps:', '    timeout-minutes: 30\n    continue-on-error: true\n    steps:')],
  ['result continue-on-error', (s) => s.replace('    needs: [changes, gate, e2e]\n    if: always()\n', '    needs: [changes, gate, e2e]\n    if: always()\n    continue-on-error: true\n')],
  ['changes continue-on-error', (s) => s.replace('    timeout-minutes: 10\n    outputs:', '    timeout-minutes: 10\n    continue-on-error: true\n    outputs:')],
  ['pull_request_target trigger added', (s) => s.replace('on:\n  pull_request:', 'on:\n  pull_request_target:\n  pull_request:')],
];

for (const [label, mutator] of e2eProcessMutations) {
  test(`E2 process rule detects mutation: ${label}`, () => {
    const mutated = mutator(workflowSource);
    assert.notEqual(mutated, workflowSource, `mutation applied: ${label}`);
    assert.throws(() => assertE2eJobStructure(mutated));
  });
}