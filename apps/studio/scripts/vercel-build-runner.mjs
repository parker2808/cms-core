import { spawnSync } from 'node:child_process';

import { executeVercelBuildPlan, planVercelBuildSteps } from './vercel-build-plan.mjs';

/**
 * @param {import('./vercel-build-plan.mjs').VercelBuildStep} step
 * @param {NodeJS.ProcessEnv} env
 * @returns {number}
 */
export function runVercelBuildStep(step, env) {
  const childEnv = { ...process.env, ...env };
  const result = spawnSync(step.command, step.args, {
    cwd: step.cwd,
    env: childEnv,
    stdio: 'inherit',
  });
  if (result.error) {
    return 1;
  }
  return result.status ?? 1;
}

/**
 * @param {{
 *   env: NodeJS.ProcessEnv;
 *   repoRoot: string;
 *   studioDir: string;
 *   log?: (line: string) => void;
 *   errorLog?: (line: string) => void;
 *   runStep?: typeof runVercelBuildStep;
 * }} options
 * @returns {Promise<number>}
 */
export async function runVercelBuild({
  env,
  repoRoot,
  studioDir,
  log,
  errorLog,
  runStep = runVercelBuildStep,
}) {
  const plan = planVercelBuildSteps({ env, repoRoot, studioDir });
  return executeVercelBuildPlan(plan, {
    env,
    runStep,
    log,
    errorLog,
  });
}