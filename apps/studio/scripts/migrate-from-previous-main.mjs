#!/usr/bin/env node
/**
 * Apply prisma/migrations from the PR base ref, then the PR head migrations on a fresh database.
 * Fail closed when the base ref is unusable. DATABASE_URL must point at a throwaway TiDB instance on loopback (localhost, 127.0.0.1 or [::1]).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loopbackHostOf, loopbackRefusalMessage, LoopbackUrlError } from './loopback-db-url.mjs';

const defaultRepoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const repoRoot = process.env.STUDIO_MIGRATE_REPO_ROOT?.trim() || defaultRepoRoot;
const baseRef = process.env.DIFF_BASE?.trim() ?? '';
const databaseUrl = process.env.DATABASE_URL?.trim() ?? '';
const dryRun = process.env.STUDIO_MIGRATE_CHAIN_DRY_RUN === '1';

if (!databaseUrl) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

// Refuse before any git or Prisma call. The Prisma CLI gets no TLS option here, so loopback only.
try {
  loopbackHostOf(databaseUrl);
} catch (err) {
  console.error(loopbackRefusalMessage(err instanceof LoopbackUrlError ? err.code : 'DB_URL_INVALID'));
  process.exit(1);
}

function runGit(args) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
}

function runPrismaDeploy(phase) {
  if (dryRun) {
    console.log(`[dry-run] prisma migrate deploy (${phase})`);
    return;
  }
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
}

function listMigrationDirs(root) {
  if (!existsSync(root)) {
    return [];
  }
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

if (!baseRef) {
  console.error('DIFF_BASE is missing; fail closed');
  process.exit(1);
}

if (baseRef.length !== 40 || !/^[0-9a-f]{40}$/.test(baseRef)) {
  console.error('DIFF_BASE is not a usable commit SHA; fail closed');
  process.exit(1);
}

try {
  runGit(['cat-file', '-e', `${baseRef}^{commit}`]);
} catch {
  console.error('DIFF_BASE does not resolve to a commit; fail closed');
  process.exit(1);
}

const headMigrationsDir = join(repoRoot, 'prisma', 'migrations');
if (!existsSync(headMigrationsDir)) {
  console.log('PR has no prisma/migrations; nothing to chain');
  process.exit(0);
}

let baseHasMigrations = false;
try {
  const names = runGit(['ls-tree', '-d', '--name-only', `${baseRef}:prisma/migrations`]);
  baseHasMigrations = names.length > 0;
} catch {
  // baseHasMigrations stays false
}

if (!baseHasMigrations) {
  console.log('Base ref has no prisma/migrations; apply PR migrations only');
  runPrismaDeploy('head-only-no-base-tree');
  process.exit(0);
}

const baseSnapshot = mkdtempSync(join(tmpdir(), 'studio-base-migrations-'));
const extracted = join(baseSnapshot, 'prisma', 'migrations');
execFileSync('mkdir', ['-p', dirname(extracted)]);
const archive = spawnSync('git', ['archive', baseRef, 'prisma/migrations'], {
  cwd: repoRoot,
  encoding: 'buffer',
});
if (archive.status !== 0) {
  console.error('Could not read base migrations; fail closed');
  process.exit(1);
}
execFileSync('tar', ['-x', '-C', baseSnapshot], { input: archive.stdout });

const baseDirs = listMigrationDirs(extracted);
const headDirs = listMigrationDirs(headMigrationsDir);
if (baseDirs.join(',') === headDirs.join(',')) {
  console.log('Base migrations match PR migrations; apply PR migrations only');
  rmSync(baseSnapshot, { recursive: true, force: true });
  runPrismaDeploy('head-only-base-matches');
  process.exit(0);
}

const backup = mkdtempSync(join(tmpdir(), 'studio-head-migrations-'));
cpSync(headMigrationsDir, join(backup, 'migrations'), { recursive: true });

rmSync(headMigrationsDir, { recursive: true, force: true });
cpSync(extracted, headMigrationsDir, { recursive: true });
try {
  console.log('Applying base ref migrations first');
  runPrismaDeploy('base-ref-first');
  rmSync(headMigrationsDir, { recursive: true, force: true });
  cpSync(join(backup, 'migrations'), headMigrationsDir, { recursive: true });
  console.log('Applying PR migrations on top of base');
  runPrismaDeploy('pr-head-on-base');
} finally {
  rmSync(headMigrationsDir, { recursive: true, force: true });
  cpSync(join(backup, 'migrations'), headMigrationsDir, { recursive: true });
  rmSync(backup, { recursive: true, force: true });
  rmSync(baseSnapshot, { recursive: true, force: true });
}