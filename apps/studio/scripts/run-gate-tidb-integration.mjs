#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sequence = join(
  dirname(fileURLToPath(import.meta.url)),
  'run-gate-tidb-workflow-sequence.mjs',
);
const result = spawnSync('node', [sequence], {
  cwd: join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..'),
  stdio: 'inherit',
  env: process.env,
});
process.exit(result.status ?? 1);