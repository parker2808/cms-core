import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const studioRoot = join(fileURLToPath(new URL('../', import.meta.url)));

test('studio:typecheck:traps program compiles all four test/types trap files', () => {
  const output = execFileSync('node', ['scripts/studio-traps-typecheck-guard.mjs'], {
    cwd: studioRoot,
    encoding: 'utf8',
  });
  assert.match(output, /OK \(5 trap files/);
});
