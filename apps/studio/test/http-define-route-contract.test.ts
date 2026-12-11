import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const studioRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..');

test('defineRoute passes only parsed.data into resolveResource (P2-R63)', () => {
  const src = readFileSync(join(studioRoot, 'src/server/http/define-route.ts'), 'utf8');
  assert.ok(
    src.includes('resource = config.resolveResource(parsed.data, request);'),
    'resolveResource must consume validated parse output only',
  );
});

test('defineAction passes only parsed.data into resolveResource (P2-R63)', () => {
  const src = readFileSync(join(studioRoot, 'src/server/http/define-action.ts'), 'utf8');
  assert.ok(
    src.includes('resource = config.resolveResource(parsed.data);'),
    'resolveResource must consume validated parse output only',
  );
});