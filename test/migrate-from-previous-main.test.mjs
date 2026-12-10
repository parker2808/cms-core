import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cmsRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = join(cmsRoot, 'apps/studio/scripts/migrate-from-previous-main.mjs');

const gitEnv = {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'commit.gpgsign',
  GIT_CONFIG_VALUE_0: 'false',
};

function initTempRepo(dir) {
  execSync('git init -b main', { cwd: dir, stdio: 'ignore', env: { ...process.env, ...gitEnv } });
  const email = `migrate-chain${'@'}users.noreply.invalid`;
  execSync(`git config user.email ${JSON.stringify(email)}`, {
    cwd: dir,
    stdio: 'ignore',
    env: { ...process.env, ...gitEnv },
  });
  execSync('git config user.name "migrate-chain"', {
    cwd: dir,
    stdio: 'ignore',
    env: { ...process.env, ...gitEnv },
  });
}

function writeMigration(repoDir, name, sql) {
  const migrationDir = join(repoDir, 'prisma', 'migrations', name);
  mkdirSync(migrationDir, { recursive: true });
  writeFileSync(join(migrationDir, 'migration.sql'), sql, 'utf8');
}

function commitAll(cwd, message) {
  const env = { ...process.env, ...gitEnv };
  execSync('git add -A', { cwd, stdio: 'ignore', env });
  execSync(`git commit -m ${JSON.stringify(message)}`, { cwd, stdio: 'ignore', env });
  return execSync('git rev-parse HEAD', { cwd, encoding: 'utf8', env }).trim();
}

test('migrate-from-previous-main chains when base and head migrations differ (dry-run)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'migrate-chain-'));
  initTempRepo(dir);
  writeMigration(dir, '20260101_init', 'CREATE TABLE chain_base (id INT);\n');
  const baseSha = commitAll(dir, 'base migration');
  writeMigration(dir, '20260102_extra', 'CREATE TABLE chain_head (id INT);\n');
  commitAll(dir, 'head migration');

  const stdout = execFileSync('node', [scriptPath], {
    cwd: cmsRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      STUDIO_MIGRATE_REPO_ROOT: dir,
      STUDIO_MIGRATE_CHAIN_DRY_RUN: '1',
      DIFF_BASE: baseSha,
      DATABASE_URL: 'mysql://root@localhost:1/studio_gate_chain',
    },
  });

  assert.match(stdout, /Applying base ref migrations first/);
  assert.match(stdout, /\[dry-run\] prisma migrate deploy \(base-ref-first\)/);
  assert.match(stdout, /Applying PR migrations on top of base/);
  assert.match(stdout, /\[dry-run\] prisma migrate deploy \(pr-head-on-base\)/);
});