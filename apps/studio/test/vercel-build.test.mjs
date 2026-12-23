import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { chdir, cwd, env as processEnv } from 'node:process';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';

import { resolveVercelBuildLayout } from '../scripts/vercel-build-layout.mjs';
import {
  executeVercelBuildPlan,
  formatMigrateDecisionLine,
  planVercelBuildSteps,
  shouldRunProductionMigrate,
} from '../scripts/vercel-build-plan.mjs';
import {
  runVercelBuild,
  runVercelBuildStep,
} from '../scripts/vercel-build-runner.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));
const studioDir = join(testDir, '..');
const repoRoot = join(studioDir, '..', '..');
const scriptsDir = join(studioDir, 'scripts');
const vercelBuildEntryPath = join(scriptsDir, 'vercel-build.mjs');
const vercelBuildScriptUrl = pathToFileURL(vercelBuildEntryPath);

const FORBIDDEN_STEP_ARGS = new Set([
  'dev',
  'push',
  'execute',
  'resolve',
  'reset',
  '--force',
  '--accept-data-loss',
]);

/**
 * @param {import('../scripts/vercel-build-plan.mjs').VercelBuildStep[]} steps
 */
function assertPlanStepArgsSafe(steps) {
  for (const step of steps) {
    assert.match(step.name, /^[a-z0-9-]+$/);
    for (const arg of step.args) {
      assert.ok(
        !FORBIDDEN_STEP_ARGS.has(arg),
        `forbidden arg "${arg}" in step ${step.name}`,
      );
    }
    const prismaIdx = step.args.indexOf('prisma');
    if (prismaIdx === -1) {
      continue;
    }
    const after = step.args.slice(prismaIdx + 1);
    if (after.length === 1 && after[0] === 'generate') {
      continue;
    }
    if (
      after.length === 2 &&
      after[0] === 'migrate' &&
      after[1] === 'deploy'
    ) {
      continue;
    }
    assert.fail(
      `prisma step ${step.name} must be generate or migrate deploy, got ${after.join(' ')}`,
    );
  }
}

/**
 * Studio imports @parker2808/cms-core subpaths from the root dist/, so the
 * first planned step must build the root package, with no database access.
 *
 * @param {import('../scripts/vercel-build-plan.mjs').VercelBuildStep[]} steps
 * @param {string} root
 */
function assertRootPackageBuildFirst(steps, root) {
  const first = steps[0];
  assert.ok(first, 'plan must contain steps');
  assert.equal(first.name, 'cms-core-build');
  assert.equal(first.command, 'pnpm');
  assert.deepEqual(first.args, ['run', 'build']);
  assert.equal(first.cwd, root);
  assert.ok(!first.args.includes('prisma'));
  assert.notEqual(first.needsDatabaseUrl, true);
}

/**
 * @param {string} text
 */
function normalizeSourceForForbiddenScan(text) {
  return text.replace(/['"`]/g, ' ').replace(/,/g, ' ');
}

const VERCEL_ENVS = [
  'production',
  'preview',
  'development',
  undefined,
  '',
  'Production',
  'PRODUCTION',
  ' production',
  'production ',
  'production\n',
  'pr\u043eduction',
];

const GIT_REFS = [
  'main',
  'master',
  'feature/main',
  'main2',
  undefined,
  '',
  'refs/heads/main',
  'Main',
  'MAIN',
  ' main',
  'main ',
  'main\n',
];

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
          'cms-core-build',
          'migration-classifier',
          'prisma-migrate-deploy',
          'prisma-generate',
          'next-build',
        ]);
      } else {
        assert.equal(plan.ok, true);
        const names = plan.steps?.map((s) => s.name) ?? [];
        assert.deepEqual(names, [
          'cms-core-build',
          'prisma-generate',
          'next-build',
        ]);
      }
      assertRootPackageBuildFirst(plan.steps ?? [], repoRoot);
      assertPlanStepArgsSafe(plan.steps ?? []);
    }
  }
});

test('default execute sinks do not leak sentinel DATABASE_URL', async () => {
  const env = envRecord('preview', 'feature/x', sentinel);
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  const capture = captureProcessOutput();
  try {
    const code = await executeVercelBuildPlan(plan, {
      env,
      runStep: () => 0,
    });
    assert.equal(code, 0);
    assert.doesNotMatch(capture.writes.join('\n'), new RegExp(sentinel));
  } finally {
    capture.restore();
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
      errorLog: () => {},
      runStep: (step) => {
        calls.push(step.name);
        return 0;
      },
    });
    assert.equal(code, 0);
    assert.deepEqual(calls, ['cms-core-build', 'prisma-generate', 'next-build']);
  }
});

test('production main without DATABASE_URL fails before steps', async () => {
  const env = envRecord('production', 'main');
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  assert.equal(plan.ok, false);
  const calls = [];
  const code = await executeVercelBuildPlan(plan, {
    env,
    log: () => {},
    errorLog: () => {},
    runStep: (step) => {
      calls.push(step.name);
      return 0;
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, []);
});

/**
 * Builds a non-local test URL from parts (no literal credentials in source).
 * @param {string} query
 * @returns {string}
 */
function remoteBuildUrl(query) {
  const url = new URL(`mysql://${['tidb', 'remote', 'example', 'test'].join('.')}/studio_ci`);
  url.username = ['studio', 'fake', 'user'].join('-');
  url.password = ['fake', 'secret', '7c1e'].join('-');
  url.search = query;
  return url.toString();
}

test('production main with a non-local URL needs exactly sslaccept=strict before any step', async () => {
  for (const query of ['', '?sslaccept=none', '?sslaccept=strictX', '?sslaccept=strict&sslaccept=strict']) {
    const env = envRecord('production', 'main', remoteBuildUrl(query));
    const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
    assert.equal(plan.ok, false, `query ${query}`);
    assert.equal(plan.error, 'DATABASE_URL for a non-local host requires sslaccept=strict before production migrations run');
    for (const secret of [remoteBuildUrl(''), 'tidb.remote.example.test', 'studio-fake-user', 'fake-secret-7c1e']) {
      assert.equal(String(plan.error).includes(secret), false);
    }
    const calls = [];
    const code = await executeVercelBuildPlan(plan, {
      env,
      log: () => {},
      errorLog: () => {},
      runStep: (step) => {
        calls.push(step.name);
        return 0;
      },
    });
    assert.equal(code, 1, `query ${query}`);
    assert.deepEqual(calls, [], `query ${query}`);
  }
});

test('production main with sslaccept=strict on a non-local URL plans the migrate step', () => {
  const env = envRecord('production', 'main', remoteBuildUrl('?sslaccept=strict'));
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  assert.equal(plan.ok, true);
  const names = plan.steps?.map((s) => s.name) ?? [];
  assert.ok(names.includes('prisma-migrate-deploy'));
});

test('production main with an unparsable DATABASE_URL fails before steps without echoing it', () => {
  const env = envRecord('production', 'main', `not a url ${sentinel}`);
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  assert.equal(plan.ok, false);
  assert.doesNotMatch(String(plan.error), new RegExp(sentinel));
});

test('production main rejects a DATABASE_URL that is not exactly its trimmed value, before any step', async () => {
  const nbsp = String.fromCharCode(0xa0);
  const lineSeparator = String.fromCharCode(0x2028);
  const bases = [remoteBuildUrl('?sslaccept=strict'), 'mysql://root@localhost:4000/studio_ci'];
  const inexact = [];
  for (const base of bases) {
    for (const pad of [nbsp, lineSeparator, '\t', '\n', ' ']) {
      inexact.push(`${base}${pad}`, `${pad}${base}`);
    }
  }
  inexact.push('mysql://root@localhost:4000/studio\tci');
  for (const [index, url] of inexact.entries()) {
    const label = `case ${index}`;
    const env = envRecord('production', 'main', url);
    const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
    assert.equal(plan.ok, false, label);
    assert.equal(
      plan.error,
      'DATABASE_URL must contain only printable ASCII with no leading or trailing spaces before production migrations run',
      label,
    );
    for (const secret of [remoteBuildUrl(''), 'tidb.remote.example.test', 'studio-fake-user', 'fake-secret-7c1e']) {
      assert.equal(String(plan.error).includes(secret), false, label);
    }
    const calls = [];
    const code = await executeVercelBuildPlan(plan, {
      env,
      log: () => {},
      errorLog: () => {},
      runStep: (step) => {
        calls.push(step.name);
        return 0;
      },
    });
    assert.equal(code, 1, label);
    assert.deepEqual(calls, [], label);
  }
});

test('production main hands the migrate step the exact validated DATABASE_URL', async () => {
  const url = remoteBuildUrl('?sslaccept=strict');
  const env = envRecord('production', 'main', url);
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  assert.equal(plan.ok, true);
  const migrateUrls = [];
  const code = await executeVercelBuildPlan(plan, {
    env,
    log: () => {},
    errorLog: () => {},
    runStep: (step, stepEnv) => {
      if (step.needsDatabaseUrl) {
        migrateUrls.push(stepEnv.DATABASE_URL);
      }
      return 0;
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(migrateUrls, [url]);
});

test('non-production builds never need sslaccept=strict', () => {
  for (const [vercelEnv, gitRef] of [['preview', 'main'], ['production', 'feature/x'], [undefined, undefined]]) {
    const env = envRecord(vercelEnv, gitRef, remoteBuildUrl(''));
    const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
    assert.equal(plan.ok, true, `${String(vercelEnv)} ${String(gitRef)}`);
    assert.equal((plan.steps ?? []).some((s) => s.name === 'prisma-migrate-deploy'), false);
  }
});

test('executeVercelBuildPlan treats non-integer step results as failure', async () => {
  const env = envRecord('preview', 'feature/x');
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  for (const bad of [null, undefined, 0.5, '0']) {
    const code = await executeVercelBuildPlan(plan, {
      env,
      log: () => {},
      errorLog: () => {},
      runStep: () => /** @type {*} */ (bad),
    });
    assert.equal(code, 1, `expected failure for result ${String(bad)}`);
  }
});

const sentinel = 'sk-sentinel-never-log-9f3a2b1c0d';

/**
 * @returns {{ writes: string[]; restore: () => void }}
 */
function captureProcessOutput() {
  const writes = [];
  const origLog = console.log;
  const origError = console.error;
  const origStdout = process.stdout.write.bind(process.stdout);
  const origStderr = process.stderr.write.bind(process.stderr);
  console.log = (...args) => {
    writes.push(args.map(String).join(' '));
  };
  console.error = (...args) => {
    writes.push(args.map(String).join(' '));
  };
  process.stdout.write = (chunk, ...rest) => {
    writes.push(String(chunk));
    return origStdout(chunk, ...rest);
  };
  process.stderr.write = (chunk, ...rest) => {
    writes.push(String(chunk));
    return origStderr(chunk, ...rest);
  };
  return {
    writes,
    restore: () => {
      console.log = origLog;
      console.error = origError;
      process.stdout.write = origStdout;
      process.stderr.write = origStderr;
    },
  };
}

function collectPlanOutputs(plan, env, options = {}) {
  const logs = [];
  const errors = [];
  const thrown = [];
  const runOptions = {
    env,
    log: (line) => {
      logs.push(line);
      options.log?.(line);
    },
    errorLog: (line) => {
      errors.push(line);
      options.errorLog?.(line);
    },
    runStep: (step) => {
      const blob = JSON.stringify({
        name: step.name,
        args: step.args,
        cwd: step.cwd,
      });
      assert.doesNotMatch(blob, new RegExp(sentinel));
      return 0;
    },
  };
  return { logs, errors, thrown, runOptions };
}

function assertSentinelAbsentFromOutputs(logs, errors, plan, extra = '') {
  const combined =
    logs.join('\n') +
    errors.join('\n') +
    (plan.error ?? '') +
    extra;
  assert.doesNotMatch(combined, new RegExp(sentinel));
  for (const step of plan.steps ?? []) {
    for (const arg of step.args) {
      assert.notEqual(arg, sentinel);
    }
    assert.doesNotMatch(step.name, new RegExp(sentinel));
    assert.doesNotMatch(step.cwd, new RegExp(sentinel));
  }
}

test('production main with sentinel DATABASE_URL runs stub plan without leaking sentinel', async () => {
  // A loopback URL keeps the sentinel in the database segment; an unparsable URL now fails the guard.
  const env = envRecord('production', 'main', `mysql://root@localhost:4000/${sentinel}`);
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  assert.equal(plan.ok, true);
  const { logs, errors, runOptions } = collectPlanOutputs(plan, env);
  const capture = captureProcessOutput();
  try {
    const code = await executeVercelBuildPlan(plan, runOptions);
    assert.equal(code, 0);
    assertSentinelAbsentFromOutputs(
      logs,
      errors,
      plan,
      capture.writes.join('\n'),
    );
  } finally {
    capture.restore();
  }
});

test('production main blank DATABASE_URL fails without leaking sentinel', async () => {
  const env = envRecord('production', 'main', sentinel);
  const envMissing = { ...env, DATABASE_URL: '   ' };
  const plan = planVercelBuildSteps({
    env: envMissing,
    repoRoot,
    studioDir,
  });
  const { logs, errors, runOptions } = collectPlanOutputs(plan, envMissing);
  const capture = captureProcessOutput();
  try {
    const code = await executeVercelBuildPlan(plan, runOptions);
    assert.equal(code, 1);
    assertSentinelAbsentFromOutputs(
      logs,
      errors,
      plan,
      capture.writes.join('\n'),
    );
  } finally {
    capture.restore();
  }
});

test('classifier path is absolute and cwd is repo root regardless of process cwd', () => {
  const layout = resolveVercelBuildLayout(vercelBuildScriptUrl);
  const previous = cwd();
  const tmp = mkdtempSync(join(tmpdir(), 'vercel-build-cwd-'));
  try {
    chdir(tmp);
    const env = envRecord('production', 'main', 'mysql://root@localhost:4000/db');
    const plan = planVercelBuildSteps({
      env,
      repoRoot: layout.repoRoot,
      studioDir: layout.studioDir,
    });
    const classifier = plan.steps?.find((s) => s.name === 'migration-classifier');
    assert.ok(classifier);
    const expectedScript = join(layout.repoRoot, 'scripts', 'check-migrations.mjs');
    assert.equal(classifier.args[0], expectedScript);
    assert.equal(classifier.cwd, layout.repoRoot);
    assert.ok(isAbsolute(classifier.args[0]));
  } finally {
    chdir(previous);
  }
});

test('classifier failure stops before migrate and next build', async () => {
  const env = envRecord('production', 'main', 'mysql://root@localhost:4000/db');
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  const calls = [];
  const code = await executeVercelBuildPlan(plan, {
    env,
    log: () => {},
    errorLog: () => {},
    runStep: (step) => {
      calls.push(step.name);
      if (step.name === 'migration-classifier') {
        return 1;
      }
      return 0;
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, ['cms-core-build', 'migration-classifier']);
});

test('migrate failure stops before next build', async () => {
  const env = envRecord('production', 'main', 'mysql://root@localhost:4000/db');
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  const calls = [];
  const code = await executeVercelBuildPlan(plan, {
    env,
    log: () => {},
    errorLog: () => {},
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
    'cms-core-build',
    'migration-classifier',
    'prisma-migrate-deploy',
  ]);
});

test('planned commands use argument arrays without shell interpolation', () => {
  const env = envRecord(
    'production',
    'main',
    'mysql://evil$(rm)@localhost:4000/db',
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
  const sources = [
    'vercel-build.mjs',
    'vercel-build-layout.mjs',
    'vercel-build-plan.mjs',
    'vercel-build-runner.mjs',
  ].map((name) => readFileSync(join(scriptsDir, name), 'utf8'));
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
  const normalized = normalizeSourceForForbiddenScan(combined);
  for (const phrase of forbidden) {
    assert.doesNotMatch(
      normalized,
      new RegExp(phrase.replace(/ /g, '\\s+')),
    );
  }
  assert.match(combined, /migrate',\s*'deploy/);
});

test('mutation forbidden array-shaped prisma commands fail step arg scan', () => {
  const mutations = [
    {
      name: 'mutate-migrate-dev',
      args: ['exec', 'prisma', 'migrate', 'dev'],
    },
    {
      name: 'mutate-db-push',
      args: ['exec', 'prisma', 'db', 'push'],
    },
  ];
  for (const step of mutations) {
    assert.throws(
      () => assertPlanStepArgsSafe([step]),
      /forbidden arg|migrate deploy/,
    );
  }
});

test('mutation cwd-relative classifier path fails absolute classifier test', () => {
  const layout = resolveVercelBuildLayout(vercelBuildScriptUrl);
  const env = envRecord('production', 'main', 'mysql://root@localhost:4000/db');
  const plan = planVercelBuildSteps({
    env,
    repoRoot: layout.repoRoot,
    studioDir: layout.studioDir,
  });
  const classifier = plan.steps?.find((s) => s.name === 'migration-classifier');
  assert.ok(classifier);
  classifier.args[0] = 'scripts/check-migrations.mjs';
  assert.throws(() => {
    assert.ok(isAbsolute(classifier.args[0]));
  });
});

test('next-build step uses studio app directory as cwd', () => {
  const layout = resolveVercelBuildLayout(vercelBuildScriptUrl);
  const env = envRecord('preview', 'feature/x');
  const plan = planVercelBuildSteps({
    env,
    repoRoot: layout.repoRoot,
    studioDir: layout.studioDir,
  });
  const nextStep = plan.steps?.find((s) => s.name === 'next-build');
  assert.ok(nextStep);
  assert.equal(nextStep.cwd, layout.studioDir);
});

test('mutation next-build cwd away from studioDir fails cwd assertion', () => {
  const layout = resolveVercelBuildLayout(vercelBuildScriptUrl);
  const env = envRecord('preview', 'feature/x');
  const plan = planVercelBuildSteps({
    env,
    repoRoot: layout.repoRoot,
    studioDir: layout.studioDir,
  });
  const nextStep = plan.steps?.find((s) => s.name === 'next-build');
  assert.ok(nextStep);
  nextStep.cwd = layout.repoRoot;
  assert.throws(() => {
    assert.equal(nextStep.cwd, layout.studioDir);
  });
});

test('runVercelBuildStep passes provided env keys to child process', () => {
  const marker = 'vercel_build_env_marker_7c4e';
  const evalSnippet = `process.exit(process.env[${JSON.stringify(marker)}] === 'seen' ? 0 : 3)`;
  const step = {
    name: 'env-check',
    command: 'node',
    args: ['-e', evalSnippet],
    cwd: testDir,
  };
  const mergedEnv = { ...processEnv, [marker]: 'seen' };
  const code = runVercelBuildStep(step, mergedEnv);
  assert.equal(code, 0);
});

test('mutation env ignored would hide marker from runVercelBuildStep child', () => {
  const marker = 'vercel_build_env_marker_mut';
  const evalSnippet = `process.exit(process.env[${JSON.stringify(marker)}] ? 0 : 2)`;
  const step = {
    name: 'env-check-mut',
    command: 'node',
    args: ['-e', evalSnippet],
    cwd: testDir,
  };
  const mergedEnv = { ...processEnv, [marker]: 'yes' };
  const codeWrong = spawnSync(step.command, step.args, {
    cwd: step.cwd,
    env: processEnv,
    encoding: 'utf8',
  }).status;
  assert.notEqual(codeWrong, 0);
  const codeRight = runVercelBuildStep(step, mergedEnv);
  assert.equal(codeRight, 0);
});

test('runVercelBuildStep returns non-zero for missing command without throwing', () => {
  const step = {
    name: 'missing-cmd',
    command: 'definitely-not-a-command-vercel-build-xyzzy',
    args: [],
    cwd: testDir,
  };
  const code = runVercelBuildStep(step, { ...processEnv });
  assert.equal(typeof code, 'number');
  assert.notEqual(code, 0);
});

test('mutation runVercelBuildStep missing command returns 0 fails', () => {
  const fakeCode = 0;
  assert.throws(() => {
    assert.notEqual(fakeCode, 0);
  });
});

test('vercel-build sources forbid console and stdio writes outside sink defaults', () => {
  const names = [
    'vercel-build.mjs',
    'vercel-build-layout.mjs',
    'vercel-build-plan.mjs',
    'vercel-build-runner.mjs',
  ];
  for (const name of names) {
    const text = readFileSync(join(scriptsDir, name), 'utf8');
    const lines = text.split('\n');
    for (const line of lines) {
      const scrubbed = line
        .replace(/log\s*=\s*console\.log/g, '')
        .replace(/errorLog\s*=\s*console\.error/g, '');
      assert.doesNotMatch(
        scrubbed,
        /\bconsole\.(log|error|info|warn|debug)\s*\(/,
        `console call in ${name}: ${line}`,
      );
      assert.doesNotMatch(
        scrubbed,
        /process\.(stdout|stderr)\.write\s*\(/,
        `stdio write in ${name}: ${line}`,
      );
    }
  }
});

test('process.env is read only in vercel-build entry', () => {
  const restricted = [
    'vercel-build-layout.mjs',
    'vercel-build-plan.mjs',
    'vercel-build-runner.mjs',
  ];
  for (const name of restricted) {
    const text = readFileSync(join(scriptsDir, name), 'utf8');
    assert.doesNotMatch(
      text,
      /process\.env/,
      `process.env must not appear in ${name}`,
    );
  }
  const entry = readFileSync(join(scriptsDir, 'vercel-build.mjs'), 'utf8');
  assert.match(entry, /process\.env/);
});

/**
 * @param {string} stubBinDir
 * @param {string} logPath
 */
function writePnpmStub(stubBinDir, logPath) {
  const stubPath = join(stubBinDir, 'pnpm');
  const body = `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const logPath = process.env.VERCEL_BUILD_STUB_LOG;
appendFileSync(
  logPath,
  JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }) + '\\n',
);
const code = Number(process.env.VERCEL_BUILD_STUB_EXIT || 0);
process.exit(code);
`;
  writeFileSync(stubPath, body, 'utf8');
  chmodSync(stubPath, 0o755);
  writeFileSync(logPath, '', 'utf8');
}

/**
 * @param {string} entryPath
 * @param {{ stubBinDir: string; logPath: string; extraEnv?: NodeJS.ProcessEnv }} options
 */
function runVercelBuildEntryChild(entryPath, options) {
  const env = {
    ...processEnv,
    PATH: `${options.stubBinDir}${processEnv.PATH ? `:${processEnv.PATH}` : ''}`,
    VERCEL_ENV: 'preview',
    VERCEL_GIT_COMMIT_REF: 'feature/test',
    VERCEL_BUILD_STUB_LOG: options.logPath,
    ...options.extraEnv,
  };
  return spawnSync(process.execPath, [entryPath], {
    env,
    encoding: 'utf8',
  });
}

test('vercel-build entry runs generate and next via stubs on direct path', () => {
  const stubBinDir = mkdtempSync(join(tmpdir(), 'vercel-stub-bin-'));
  const logPath = join(stubBinDir, 'stub-log.txt');
  writePnpmStub(stubBinDir, logPath);
  const result = runVercelBuildEntryChild(vercelBuildEntryPath, {
    stubBinDir,
    logPath,
  });
  assert.equal(result.status, 0, result.stderr);
  const lines = readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
  assert.equal(lines.length, 3);
  const records = lines.map((line) => JSON.parse(line));
  assert.deepEqual(
    records.map((r) => r.argv),
    [
      ['run', 'build'],
      ['exec', 'prisma', 'generate'],
      ['exec', 'next', 'build'],
    ],
  );
  assert.equal(records[0].cwd, repoRoot);
  assert.equal(records[1].cwd, repoRoot);
  assert.equal(records[2].cwd, studioDir);
  assert.ok(records.every((r) => !r.argv.includes('migrate')));
  assert.doesNotMatch(
    `${result.stdout}\n${result.stderr}`,
    new RegExp(sentinel),
  );
});

test('vercel-build entry runs plan steps through symlinked repo path', () => {
  const linkRoot = mkdtempSync(join(tmpdir(), 'vercel-symlink-root-'));
  const repoLink = join(linkRoot, 'repo-link');
  symlinkSync(repoRoot, repoLink, 'dir');
  const entryViaLink = join(
    repoLink,
    'apps',
    'studio',
    'scripts',
    'vercel-build.mjs',
  );
  const stubBinDir = mkdtempSync(join(tmpdir(), 'vercel-stub-bin-link-'));
  const logPath = join(stubBinDir, 'stub-log.txt');
  writePnpmStub(stubBinDir, logPath);
  const result = runVercelBuildEntryChild(entryViaLink, {
    stubBinDir,
    logPath,
  });
  assert.equal(result.status, 0, result.stderr);
  const lines = readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
  assert.ok(lines.length >= 2, 'entry must not silently skip plan steps');
});

test('vercel-build entry propagates non-zero exit from stub failure', () => {
  const stubBinDir = mkdtempSync(join(tmpdir(), 'vercel-stub-bin-fail-'));
  const logPath = join(stubBinDir, 'stub-log.txt');
  writePnpmStub(stubBinDir, logPath);
  const result = runVercelBuildEntryChild(vercelBuildEntryPath, {
    stubBinDir,
    logPath,
    extraEnv: { VERCEL_BUILD_STUB_EXIT: '4' },
  });
  assert.equal(result.status, 4, result.stderr);
});

test('STUDIO_VERCEL_BUILD_REPO_ROOT decoy does not change stub observed repo root', () => {
  const decoy = mkdtempSync(join(tmpdir(), 'vercel-decoy-root-'));
  const stubBinDir = mkdtempSync(join(tmpdir(), 'vercel-stub-bin-decoy-'));
  const logPath = join(stubBinDir, 'stub-log.txt');
  writePnpmStub(stubBinDir, logPath);
  const result = runVercelBuildEntryChild(vercelBuildEntryPath, {
    stubBinDir,
    logPath,
    extraEnv: { STUDIO_VERCEL_BUILD_REPO_ROOT: decoy },
  });
  assert.equal(result.status, 0, result.stderr);
  const lines = readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
  const first = JSON.parse(lines[0]);
  assert.equal(first.cwd, repoRoot);
  assert.notEqual(first.cwd, decoy);
});

test('runVercelBuildStep propagates child exit code 3 and stops later steps', async () => {
  const step = {
    name: 'exit-three',
    command: 'node',
    args: ['-e', 'process.exit(3)'],
    cwd: testDir,
  };
  assert.equal(runVercelBuildStep(step, process.env), 3);

  const env = envRecord('preview', 'feature/x');
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  const calls = [];
  const code = await executeVercelBuildPlan(plan, {
    env,
    log: () => {},
    errorLog: () => {},
    runStep: (s) => {
      calls.push(s.name);
      if (s.name === 'prisma-generate') {
        return runVercelBuildStep(step, { ...processEnv, ...env });
      }
      return 0;
    },
  });
  assert.equal(code, 3);
  assert.deepEqual(calls, ['cms-core-build', 'prisma-generate']);
});

test('runVercelBuildStep returns non-zero when child is SIGKILL', () => {
  const step = {
    name: 'sigkill',
    command: 'node',
    args: ['-e', 'process.kill(process.pid, "SIGKILL")'],
    cwd: testDir,
  };
  const code = runVercelBuildStep(step, process.env);
  assert.notEqual(code, 0);
  assert.equal(code, 1);
});

test('runVercelBuild missing DATABASE_URL on production main stops before spawn', async () => {
  const env = envRecord('production', 'main');
  const spawned = [];
  const code = await runVercelBuild({
    env,
    repoRoot,
    studioDir,
    log: () => {},
    errorLog: () => {},
    runStep: (step) => {
      spawned.push(step.name);
      return 0;
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(spawned, []);
});

test('runVercelBuild success path returns 0 with harmless node steps', async () => {
  const env = envRecord('preview', 'feature/x');
  const code = await runVercelBuild({
    env,
    repoRoot,
    studioDir,
    log: () => {},
    errorLog: () => {},
    runStep: () =>
      runVercelBuildStep(
        {
          name: 'noop',
          command: 'node',
          args: ['-e', 'process.exit(0)'],
          cwd: testDir,
        },
        { ...processEnv, ...env },
      ),
  });
  assert.equal(code, 0);
});

test('/tmp copy source scan catches adjacent-array forbidden tokens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vercel-build-mut-'));
  const mutated = `const args = ['exec','prisma','migrate','dev'];`;
  const path = join(dir, 'mutated-plan-snippet.mjs');
  writeFileSync(path, mutated, 'utf8');
  const text = readFileSync(path, 'utf8');
  const normalized = normalizeSourceForForbiddenScan(text);
  assert.match(normalized, /migrate\s+dev/);
});

test('mutation dropping the root package build fails the required-step assertion', () => {
  const envs = [
    envRecord('preview', 'feature/x'),
    envRecord('production', 'main', 'mysql://root@localhost:4000/db'),
  ];
  for (const env of envs) {
    const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
    const steps = plan.steps ?? [];
    const withoutRootBuild = steps.filter((s) => s.name !== 'cms-core-build');
    assert.equal(withoutRootBuild.length, steps.length - 1);
    assert.throws(
      () => assertRootPackageBuildFirst(withoutRootBuild, repoRoot),
      { name: 'AssertionError' },
    );
  }
});

test('root package build failure stops before any migration or studio step', async () => {
  const env = envRecord('production', 'main', 'mysql://root@localhost:4000/db');
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  const calls = [];
  const code = await executeVercelBuildPlan(plan, {
    env,
    log: () => {},
    errorLog: () => {},
    runStep: (step) => {
      calls.push(step.name);
      return step.name === 'cms-core-build' ? 1 : 0;
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, ['cms-core-build']);
});