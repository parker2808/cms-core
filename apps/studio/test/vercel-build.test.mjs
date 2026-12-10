import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  executeVercelBuildPlan,
  formatMigrateDecisionLine,
  planVercelBuildSteps,
  shouldRunProductionMigrate,
} from '../scripts/vercel-build-plan.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));
const studioDir = join(testDir, '..');
const repoRoot = join(studioDir, '..', '..');
const scriptsDir = join(studioDir, 'scripts');

const VERCEL_ENVS = [
  'production',
  'preview',
  'development',
  undefined,
  '',
  'Production',
  'PRODUCTION',
];

const GIT_REFS = ['main', 'master', 'feature/main', 'main2', undefined, ''];

function envRecord(vercelEnv, gitRef, databaseUrl) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {};
  if (vercelEnv !== undefined) {
    env.VERCEL_ENV = vercelEnv;
  }
  if (gitRef !== undefined) {
    env.VERCEL_GIT_COMMIT_REF = gitRef;
  }
  if (databaseUrl !== undefined) {
    env.DATABASE_URL = databaseUrl;
  }
  return env;
}

test('migrate decision matrix: only production and main', () => {
  for (const vercelEnv of VERCEL_ENVS) {
    for (const gitRef of GIT_REFS) {
      const env = envRecord(vercelEnv, gitRef);
      const expectMigrate = vercelEnv === 'production' && gitRef === 'main';
      assert.equal(
        shouldRunProductionMigrate(env),
        expectMigrate,
        `VERCEL_ENV=${String(vercelEnv)} VERCEL_GIT_COMMIT_REF=${String(gitRef)}`,
      );
    }
  }
});

test('plan steps matrix: classifier and migrate only on production main', () => {
  for (const vercelEnv of VERCEL_ENVS) {
    for (const gitRef of GIT_REFS) {
      const env = envRecord(vercelEnv, gitRef, 'mysql://user:pass@localhost/db');
      const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
      const expectMigrate = vercelEnv === 'production' && gitRef === 'main';
      if (expectMigrate) {
        assert.equal(plan.ok, true);
        const names = plan.steps?.map((s) => s.name) ?? [];
        assert.deepEqual(names, [
          'migration-classifier',
          'prisma-migrate-deploy',
          'prisma-generate',
          'next-build',
        ]);
      } else {
        assert.equal(plan.ok, true);
        const names = plan.steps?.map((s) => s.name) ?? [];
        assert.deepEqual(names, ['prisma-generate', 'next-build']);
      }
    }
  }
});

test('preview and development without DATABASE_URL plan generate and next build', async () => {
  for (const vercelEnv of ['preview', 'development', undefined]) {
    const env = envRecord(vercelEnv, 'feature/main');
    const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
    assert.equal(plan.ok, true);
    const calls = [];
    const code = await executeVercelBuildPlan(plan, {
      env,
      log: () => {},
      runStep: (step) => {
        calls.push(step.name);
        return 0;
      },
    });
    assert.equal(code, 0);
    assert.deepEqual(calls, ['prisma-generate', 'next-build']);
  }
});

test('production main without DATABASE_URL fails before steps', async () => {
  const env = envRecord('production', 'main');
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  assert.equal(plan.ok, false);
  const calls = [];
  const stderr = [];
  const code = await executeVercelBuildPlan(plan, {
    env,
    log: () => {},
    runStep: (step) => {
      calls.push(step.name);
      return 0;
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, []);
});

test('production main missing DATABASE_URL never logs sentinel secret', async () => {
  const sentinel = 'sk-sentinel-never-log-9f3a2b1c0d';
  const env = envRecord('production', 'main', sentinel);
  const envMissing = { ...env, DATABASE_URL: '   ' };
  const plan = planVercelBuildSteps({
    env: envMissing,
    repoRoot,
    studioDir,
  });
  const lines = [];
  const code = await executeVercelBuildPlan(plan, {
    env: envMissing,
    log: (line) => lines.push(line),
    runStep: () => 0,
  });
  assert.equal(code, 1);
  const combined = lines.join('\n') + (plan.error ?? '');
  assert.doesNotMatch(combined, new RegExp(sentinel));
});

test('classifier failure stops before migrate and next build', async () => {
  const env = envRecord('production', 'main', 'mysql://root@localhost:4000/db');
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  const calls = [];
  const code = await executeVercelBuildPlan(plan, {
    env,
    log: () => {},
    runStep: (step) => {
      calls.push(step.name);
      if (step.name === 'migration-classifier') {
        return 1;
      }
      return 0;
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, ['migration-classifier']);
});

test('migrate failure stops before next build', async () => {
  const env = envRecord('production', 'main', 'mysql://root@localhost:4000/db');
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  const calls = [];
  const code = await executeVercelBuildPlan(plan, {
    env,
    log: () => {},
    runStep: (step) => {
      calls.push(step.name);
      if (step.name === 'prisma-migrate-deploy') {
        return 1;
      }
      return 0;
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, [
    'migration-classifier',
    'prisma-migrate-deploy',
  ]);
});

test('planned commands use argument arrays without shell interpolation', () => {
  const env = envRecord(
    'production',
    'main',
    'mysql://evil$(rm -rf /)@localhost/db',
  );
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  assert.equal(plan.ok, true);
  for (const step of plan.steps ?? []) {
    assert.ok(Array.isArray(step.args));
    for (const arg of step.args) {
      assert.doesNotMatch(arg, /\$\(/);
    }
    assert.ok(!step.args.join(' ').includes('evil'));
  }
});

test('formatMigrateDecisionLine documents branch without env values', () => {
  assert.match(
    formatMigrateDecisionLine(envRecord('preview', 'main')),
    /migrate: no \(VERCEL_ENV!=production\)/,
  );
  assert.match(
    formatMigrateDecisionLine(envRecord('production', 'master')),
    /migrate: no \(VERCEL_GIT_COMMIT_REF!=main\)/,
  );
});

test('vercel-build scripts only use prisma migrate deploy', () => {
  const sources = ['vercel-build.mjs', 'vercel-build-plan.mjs'].map((name) =>
    readFileSync(join(scriptsDir, name), 'utf8'),
  );
  const combined = sources.join('\n');
  const forbidden = [
    'migrate dev',
    'db push',
    'db execute',
    'migrate resolve',
    'migrate reset',
    '--force',
    '--accept-data-loss',
  ];
  for (const phrase of forbidden) {
    assert.doesNotMatch(combined, new RegExp(phrase.replace(/ /g, '\\s+')));
  }
  assert.match(combined, /migrate',\s*'deploy/);
});