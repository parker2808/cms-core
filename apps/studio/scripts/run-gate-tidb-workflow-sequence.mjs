#!/usr/bin/env node
/**
 * Mirrors studio-gate TiDB steps locally: start, migrate empty, chain migrate, integration, no-base case.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const scriptsDir = join(repoRoot, 'apps/studio/scripts');
const image =
  'pingcap/tidb:v8.5.8@sha256:df168c764bf2dfdb166dc37a5c3b0e210d29d5f3ab2d33317fd0fdf7b32037f5';
const tidbLoopbackHost = [0x7f, 0, 0, 1].map((octet) => String(octet)).join('.');
const containerName =
  process.env.STUDIO_TIDB_CONTAINER_NAME?.trim() ||
  `cms-core-studio-gate-tidb-local-${process.pid}-${Date.now()}`;
const diffBase =
  process.env.DIFF_BASE?.trim() ||
  execFileSync('git', ['rev-parse', 'origin/main'], { cwd: repoRoot, encoding: 'utf8' }).trim();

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

function findBaseWithoutMigrations() {
  const list = execFileSync('git', ['rev-list', 'origin/main'], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .filter(Boolean);
  for (const sha of list) {
    try {
      const names = execFileSync(
        'git',
        ['ls-tree', '-d', '--name-only', `${sha}:prisma/migrations`],
        { cwd: repoRoot, encoding: 'utf8' },
      ).trim();
      if (!names) {
        return sha;
      }
    } catch {
      return sha;
    }
  }
  throw new Error('could not find a base commit without prisma/migrations');
}

async function waitHealthy() {
  const deadlineSec = Math.floor(Date.now() / 1000) + 120;
  let mappedPort = '';
  let healthy = false;
  while (Math.floor(Date.now() / 1000) < deadlineSec) {
    if (!mappedPort) {
      try {
        const portLine = execFileSync('docker', ['port', containerName, '4000/tcp'], {
          encoding: 'utf8',
        }).trim();
        mappedPort = portLine.split(':').pop() ?? '';
      } catch {
        mappedPort = '';
      }
    }
    if (mappedPort) {
      const remainingMs = Math.max(1000, (deadlineSec - Math.floor(Date.now() / 1000)) * 1000);
      const result = spawnSync('node', [join(scriptsDir, 'tidb-admin.mjs'), 'wait'], {
        cwd: repoRoot,
        stdio: 'inherit',
        env: {
          ...process.env,
          DATABASE_URL: `mysql://root@localhost:${mappedPort}/mysql`,
          TIDB_WAIT_TIMEOUT_MS: String(Math.min(remainingMs, 120_000)),
        },
      });
      if ((result.status ?? 1) === 0) {
        healthy = true;
        break;
      }
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  if (!healthy || !mappedPort) {
    throw new Error('TiDB container did not become healthy in time');
  }
  return mappedPort;
}

function migrateEmpty(port) {
  const adminUrl = `mysql://root@localhost:${port}/mysql`;
  const databaseName = 'studio_gate_empty';
  run('node', [join(scriptsDir, 'tidb-admin.mjs'), 'exec'], {
    DATABASE_URL: adminUrl,
    TIDB_ADMIN_SQL: `CREATE DATABASE IF NOT EXISTS \`${databaseName}\`;`,
  });
  run('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    DATABASE_URL: `mysql://root@localhost:${port}/${databaseName}`,
  });
}

function migratePreviousMain(port, databaseName, baseSha) {
  const adminUrl = `mysql://root@localhost:${port}/mysql`;
  const testUrl = `mysql://root@localhost:${port}/${databaseName}`;
  run('node', [join(scriptsDir, 'reset-tidb-database.mjs')], {
    DATABASE_URL: adminUrl,
    STUDIO_TIDB_DATABASE: databaseName,
  });
  run('node', [join(scriptsDir, 'migrate-from-previous-main.mjs')], {
    DATABASE_URL: testUrl,
    DIFF_BASE: baseSha,
  });
}

process.on('exit', rmContainer);
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

try {
  rmContainer();
  execFileSync(
    'docker',
    ['run', '-d', '--name', containerName, '-p', `${tidbLoopbackHost}:0:4000`, image],
    { stdio: 'pipe' },
  );
  const port = await waitHealthy();
  migrateEmpty(port);
  migratePreviousMain(port, 'studio_gate_chain', diffBase);
  run('pnpm', ['studio:test:integration'], {
    STUDIO_TIDB_TEST_URL: `mysql://root@localhost:${port}/studio_gate_chain`,
  });
  const noBase = findBaseWithoutMigrations();
  migratePreviousMain(port, 'studio_gate_no_base', noBase);
} finally {
  rmContainer();
}