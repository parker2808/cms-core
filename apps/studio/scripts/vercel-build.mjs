#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { executeVercelBuildPlan, planVercelBuildSteps } from './vercel-build-plan.mjs';

const studioDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const defaultRepoRoot = join(studioDir, '..', '..');
const repoRoot = process.env.STUDIO_VERCEL_BUILD_REPO_ROOT?.trim() || defaultRepoRoot;

/**
 * @param {import('./vercel-build-plan.mjs').VercelBuildStep} step
 * @param {NodeJS.ProcessEnv} env
 * @returns {number}
 */
export function runVercelBuildStep(step, env) {
  const childEnv = { ...env };
  const result = spawnSync(step.command, step.args, {
    cwd: step.cwd,
    env: childEnv,
    stdio: 'inherit',
  });
  if (result.error) {
    console.error(`step failed: ${step.name}`);
    return 1;
  }
  return result.status ?? 1;
}

const plan = planVercelBuildSteps({
  env: process.env,
  repoRoot,
  studioDir,
});

const exitCode = await executeVercelBuildPlan(plan, {
  env: process.env,
  runStep: runVercelBuildStep,
});

process.exitCode = exitCode;