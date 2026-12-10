#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

import { resolveVercelBuildLayout } from './vercel-build-layout.mjs';
import { runVercelBuild } from './vercel-build-runner.mjs';

const thisFile = fileURLToPath(import.meta.url);
const invokedAs = process.argv[1] ? fileURLToPath(pathToFileURL(process.argv[1])) : '';

if (invokedAs === thisFile) {
  const layout = resolveVercelBuildLayout(import.meta.url);

  const exitCode = await runVercelBuild({
    env: process.env,
    repoRoot: layout.repoRoot,
    studioDir: layout.studioDir,
  });

  process.exitCode = exitCode;
}

export { resolveVercelBuildLayout } from './vercel-build-layout.mjs';