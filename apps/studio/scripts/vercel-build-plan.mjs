import { join } from 'node:path';

/**
 * @typedef {{ name: string; command: string; args: string[]; cwd: string; needsDatabaseUrl?: boolean }} VercelBuildStep
 */

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {boolean}
 */
export function shouldRunProductionMigrate(env) {
  return env.VERCEL_ENV === 'production' && env.VERCEL_GIT_COMMIT_REF === 'main';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const PRINTABLE_ASCII_ONLY = /^[\x21-\x7e]+$/;

/**
 * Production migrate guard: a non-loopback DATABASE_URL must carry exactly one sslaccept=strict.
 * The value is checked exactly as given, because the migrate step receives the same raw string
 * (the runner passes the untrimmed env). A value that is not its own trimmed form, or that holds
 * any character outside printable ASCII, is rejected, never trimmed.
 * Returns a fixed message that never includes the URL, host or credentials.
 *
 * @param {string} databaseUrl raw DATABASE_URL, exactly as the migrate step will receive it
 * @returns {string | undefined} error message, or undefined when the URL passes
 */
export function checkMigrateDatabaseUrl(databaseUrl) {
  if (databaseUrl !== databaseUrl.trim() || !PRINTABLE_ASCII_ONLY.test(databaseUrl)) {
    return 'DATABASE_URL must contain only printable ASCII with no leading or trailing spaces before production migrations run';
  }
  let parsed;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    return 'DATABASE_URL must be a valid URL before production migrations run';
  }
  const host = parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname;
  if (LOOPBACK_HOSTS.has(host)) {
    return undefined;
  }
  const sslModes = parsed.searchParams.getAll('sslaccept');
  if (sslModes.length !== 1 || sslModes[0] !== 'strict') {
    return 'DATABASE_URL for a non-local host requires sslaccept=strict before production migrations run';
  }
  return undefined;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
export function formatMigrateDecisionLine(env) {
  if (shouldRunProductionMigrate(env)) {
    return 'migrate: yes (VERCEL_ENV=production, VERCEL_GIT_COMMIT_REF=main)';
  }
  const vercelEnv = env.VERCEL_ENV;
  if (vercelEnv !== 'production') {
    if (vercelEnv === undefined) {
      return 'migrate: no (VERCEL_ENV unset)';
    }
    if (vercelEnv === '') {
      return 'migrate: no (VERCEL_ENV empty)';
    }
    return 'migrate: no (VERCEL_ENV!=production)';
  }
  const ref = env.VERCEL_GIT_COMMIT_REF;
  if (ref === undefined) {
    return 'migrate: no (VERCEL_GIT_COMMIT_REF unset)';
  }
  if (ref === '') {
    return 'migrate: no (VERCEL_GIT_COMMIT_REF empty)';
  }
  return 'migrate: no (VERCEL_GIT_COMMIT_REF!=main)';
}

/**
 * @param {{ env?: NodeJS.ProcessEnv; repoRoot: string; studioDir: string }} options
 * @returns {{
 *   ok: boolean;
 *   migrateLine: string;
 *   steps?: VercelBuildStep[];
 *   error?: string;
 * }}
 */
export function planVercelBuildSteps({ env, repoRoot, studioDir }) {
  const migrateLine = formatMigrateDecisionLine(env);
  const runMigrate = shouldRunProductionMigrate(env);

  if (runMigrate) {
    const databaseUrl = env.DATABASE_URL ?? '';
    if (!databaseUrl.trim()) {
      return {
        ok: false,
        migrateLine,
        error:
          'DATABASE_URL is required for Production main builds before migrations run',
      };
    }
    const tlsError = checkMigrateDatabaseUrl(databaseUrl);
    if (tlsError) {
      return { ok: false, migrateLine, error: tlsError };
    }
  }

  /** @type {VercelBuildStep[]} */
  const steps = [];

  // Studio imports @parker2808/cms-core subpaths from the root dist/, so the
  // root package builds first. It runs before any migration step, so a broken
  // build never reaches the database. The step needs no DATABASE_URL.
  steps.push({
    name: 'cms-core-build',
    command: 'pnpm',
    args: ['run', 'build'],
    cwd: repoRoot,
  });

  if (runMigrate) {
    steps.push({
      name: 'migration-classifier',
      command: 'node',
      args: [join(repoRoot, 'scripts', 'check-migrations.mjs')],
      cwd: repoRoot,
    });
    steps.push({
      name: 'prisma-migrate-deploy',
      command: 'pnpm',
      args: ['exec', 'prisma', 'migrate', 'deploy'],
      cwd: repoRoot,
      needsDatabaseUrl: true,
    });
  }

  steps.push({
    name: 'prisma-generate',
    command: 'pnpm',
    args: ['exec', 'prisma', 'generate'],
    cwd: repoRoot,
  });
  steps.push({
    name: 'next-build',
    command: 'pnpm',
    args: ['exec', 'next', 'build'],
    cwd: studioDir,
  });

  return { ok: true, migrateLine, steps };
}

/**
 * @param {ReturnType<typeof planVercelBuildSteps>} plan
 * @param {{
 *   runStep: (step: VercelBuildStep, env: NodeJS.ProcessEnv) => number | Promise<number>;
 *   env?: NodeJS.ProcessEnv;
 *   log?: (line: string) => void;
 * }} options
 * @returns {Promise<number>}
 */
export async function executeVercelBuildPlan(
  plan,
  { runStep, env, log = console.log, errorLog = console.error },
) {
  log(plan.migrateLine);
  if (!plan.ok) {
    if (plan.error) {
      errorLog(plan.error);
    }
    return 1;
  }
  for (const step of plan.steps ?? []) {
    log(`step: ${step.name}`);
    const code = await runStep(step, env);
    if (typeof code !== 'number' || !Number.isInteger(code) || code !== 0) {
      if (typeof code === 'number' && Number.isInteger(code)) {
        return code;
      }
      return 1;
    }
  }
  return 0;
}