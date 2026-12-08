import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(join(packageRoot, 'package.json'));

test('built ./core has no runtime exports', async () => {
  const esm = await import(join(packageRoot, 'dist/core.js'));
  assert.deepEqual(Object.keys(esm), []);
  const cjs = require(join(packageRoot, 'dist/core.cjs'));
  assert.deepEqual(Object.keys(cjs), []);
});
