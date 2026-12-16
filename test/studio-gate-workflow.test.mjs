import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

  assert.match(source, /studio-gate-result:[\s\S]*?needs: \[changes, gate\]/m);
  assert.match(source, /studio-gate-result:[\s\S]*?if: always\(\)/m);
  assert.match(source, /^\s{2}gate:\n[\s\S]*?if: needs\.changes\.outputs\.studio == 'true'/m);

  const checkoutUses = [...source.matchAll(/actions\/checkout@[0-9a-f]{40}[^\n]*/g)];
  assert.equal(checkoutUses.length, 2, 'expected two checkout steps');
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

test('studio-gate-result passes when changes ok, studio=false, gate skipped', () => {
  assert.equal(
    runResultDecision({
      CHANGES_OUTCOME: 'success',
      STUDIO_FLAG: 'false',
      GATE_OUTCOME: 'skipped',
    }),
    0,
  );
});

test('studio-gate-result passes when studio=true and gate succeeded', () => {
  assert.equal(
    runResultDecision({
      CHANGES_OUTCOME: 'success',
      STUDIO_FLAG: 'true',
      GATE_OUTCOME: 'success',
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
  ['studio-gate-result needs wrong', (s) => s.replace('needs: [changes, gate]', 'needs: [changes]')],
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