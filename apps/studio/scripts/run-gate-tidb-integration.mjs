#!/usr/bin/env node
/**
 * Local gate helper: throwaway TiDB container, migrate deploy, integration tests, always cleanup.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const image =
  'pingcap/tidb:v8.5.8@sha256:df168c764bf2dfdb166dc37a5c3b0e210d29d5f3ab2d33317fd0fdf7b32037f5';
const containerName = `cms-core-s2d2-gate-tidb-${process.pid}`;
const databaseName = 'studio_gate';

function run(cmd, args, env = {}) {
  const result = spawnSync(cmd, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if ((result.status ?? 1) !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed`);
  }
}

function rmContainer() {
  spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
}

process.on('exit', rmContainer);
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

try {
  rmContainer();
  execFileSync('docker', ['run', '-d', '--name', containerName, '-p', '0:4000', image], {
    stdio: 'pipe',
  });
  const portLine = execFileSync('docker', ['port', containerName, '4000/tcp'], {
    encoding: 'utf8',
  }).trim();
  const port = portLine.split(':').pop();
  if (!port) {
    throw new Error('could not resolve TiDB host port');
  }
  const adminUrl = `mysql://root@localhost:${port}/mysql`;
  const testUrl = `mysql://root@localhost:${port}/${databaseName}`;
  run('node', [join(repoRoot, 'apps/studio/scripts/tidb-admin.mjs'), 'wait'], {
    DATABASE_URL: adminUrl,
  });
  run('node', [join(repoRoot, 'apps/studio/scripts/tidb-admin.mjs'), 'exec'], {
    DATABASE_URL: adminUrl,
    TIDB_ADMIN_SQL: `CREATE DATABASE IF NOT EXISTS \`${databaseName}\`;`,
  });
  run('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { DATABASE_URL: testUrl });
  run('pnpm', ['studio:test:integration'], { STUDIO_TIDB_TEST_URL: testUrl });
} finally {
  rmContainer();
}