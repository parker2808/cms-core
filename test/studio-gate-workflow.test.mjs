import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const workflowPath = join(root, '.github/workflows/studio-gate.yml');
const workflowSource = readFileSync(workflowPath, 'utf8');

function extractMarkedBlock(marker) {
  const begin = `# studio-gate-${marker}-begin`;
  const end = `# studio-gate-${marker}-end`;
  const start = workflowSource.indexOf(begin);
  const stop = workflowSource.indexOf(end);
  assert.notEqual(start, -1, `missing ${begin}`);
  assert.notEqual(stop, -1, `missing ${end}`);
  return workflowSource.slice(start + begin.length, stop).trim();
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