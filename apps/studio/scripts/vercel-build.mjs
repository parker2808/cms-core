#!/usr/bin/env node
import { resolveVercelBuildLayout } from './vercel-build-layout.mjs';
import { runVercelBuild } from './vercel-build-runner.mjs';

const layout = resolveVercelBuildLayout(import.meta.url);

const exitCode = await runVercelBuild({
  env: process.env,
  repoRoot: layout.repoRoot,
  studioDir: layout.studioDir,
});

process.exitCode = exitCode;