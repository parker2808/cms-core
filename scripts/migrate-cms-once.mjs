import { spawn } from 'node:child_process';
import { mkdir, rmdir, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const file = process.argv[2];
const lock = resolve(process.env.HOME ?? '.', '.t3/locks/cms-core-migrate.lock');
if (!file) throw new Error('Pass the local CMS DB env file path');
if (((await stat(file)).mode & 0o777) !== 0o600) throw new Error('CMS DB env file must be mode 0600');

// The operator uses one approved runner host. This atomic lock rejects a
// second invocation on that host; a stale lock requires manual investigation.
await mkdir(dirname(lock), { recursive: true });
try { await mkdir(lock); } catch (error) {
  if (error.code === 'EEXIST') throw new Error('CMS migration already locked; inspect before retry', { cause: error });
  throw error;
}
try {
  const environment = { ...process.env };
  delete environment.CMS_DATABASE_URL;
  delete environment.CMS_DATABASE_NAME;
  const child = spawn(process.execPath, [
    `--env-file=${file}`,
    '--input-type=module',
    '-e',
    `import { spawnSync } from 'node:child_process';
     const name = process.env.CMS_DATABASE_NAME;
     const raw = process.env.CMS_DATABASE_URL;
     if (!name || !/^cms_[a-z0-9_]+$/.test(name) || !raw) process.exit(2);
     const url = new URL(raw);
     if (!['mysql:', 'mysqls:'].includes(url.protocol) ||
         decodeURIComponent(url.pathname.slice(1)) !== name || !url.hostname) process.exit(2);
     const result = spawnSync('pnpm', ['--filter', '@parker2808/cms-api', 'exec', 'prisma', 'migrate', 'deploy'], { stdio: 'inherit' });
     process.exit(result.status ?? 1);`,
  ], { stdio: 'inherit', env: environment });
  const code = await new Promise((done) => child.on('exit', (exitCode) => done(exitCode ?? 1)));
  if (code !== 0) throw new Error(`CMS migration failed (exit ${code}); inspect ledger before retry`);
} finally {
  await rmdir(lock);
}
