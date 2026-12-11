#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const studioRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const trapsDir = join(studioRoot, 'test', 'types');
const tsconfigPath = join(trapsDir, 'tsconfig.json');

const trapSourcesOnDisk = readdirSync(trapsDir)
  .filter((name) => name.endsWith('.ts'))
  .sort();

const expectedTraps = [
  'studio-db-traps.ts',
  'studio-db-traps-positive.ts',
  'studio-db-index-surface-traps.ts',
  'studio-db-import-traps.ts',
  'studio-route-resolve-traps.ts',
];

const expectedSorted = expectedTraps.slice().sort();
if (trapSourcesOnDisk.join('\n') !== expectedSorted.join('\n')) {
  console.error(
    `studio-traps-typecheck-guard: test/types/*.ts must be exactly:\n${expectedSorted.join('\n')}\nfound:\n${trapSourcesOnDisk.join('\n')}`,
  );
  process.exit(1);
}

let listOutput;
try {
  const require = createRequire(join(studioRoot, 'package.json'));
  const tscBin = require.resolve('typescript/bin/tsc');
  listOutput = execFileSync(tscBin, ['--listFilesOnly', '-p', tsconfigPath], {
    cwd: studioRoot,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
} catch (error) {
  const err = error;
  console.error('studio-traps-typecheck-guard: tsc --listFilesOnly failed');
  if (err && typeof err === 'object' && 'stdout' in err) {
    process.stderr.write(String(err.stdout ?? ''));
    process.stderr.write(String(err.stderr ?? ''));
  }
  process.exit(1);
}

const compiledTrapFiles = listOutput
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)
  .map((abs) => relative(trapsDir, abs))
  .filter((rel) => rel.endsWith('.ts') && !rel.includes('..'))
  .sort();

const expectedCompiled = expectedSorted;
if (compiledTrapFiles.join('\n') !== expectedCompiled.join('\n')) {
  console.error(
    'studio-traps-typecheck-guard: typecheck:traps must compile all trap files under test/types',
  );
  console.error('expected compiled:', expectedCompiled);
  console.error('actual compiled:', compiledTrapFiles);
  process.exit(1);
}

console.log(
  `studio-traps-typecheck-guard: OK (${compiledTrapFiles.length} trap files in typecheck:traps program)`,
);