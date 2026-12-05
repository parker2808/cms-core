import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import canonicalKeys from '../../fixtures/public-host-registry-keys.json' with { type: 'json' };
import { hostBlocks, hostRegistry } from './host-registry.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');

function registryKeysFromSource(source, exportName) {
  const marker = `export const ${exportName}`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `missing export ${exportName}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  let end = open;
  for (; end < source.length; end += 1) {
    const char = source[end];
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const body = source.slice(open + 1, end);
  return [...body.matchAll(/^\s{2}'?([a-z][a-z0-9-]*)'?:/gm)].map((match) => match[1]).sort();
}

test('migration registries match the pinned public-host key manifest', () => {
  assert.deepEqual([...canonicalKeys.treeComponents].sort(), Object.keys(hostRegistry).sort());
  assert.deepEqual([...canonicalKeys.legacyBlocks].sort(), Object.keys(hostBlocks).sort());
});

test('B2 API and admin tree registries match the migration hostRegistry keys', () => {
  const api = readFileSync(join(repoRoot, 'apps/api/src/host-tree.ts'), 'utf8');
  const admin = readFileSync(join(repoRoot, 'apps/admin/src/lib/blocks.ts'), 'utf8');
  const apiKeys = registryKeysFromSource(api, 'hostTreeRegistry');
  const adminKeys = registryKeysFromSource(admin, 'hostBlocks');
  const migrateKeys = Object.keys(hostRegistry).sort();
  assert.deepEqual(apiKeys, migrateKeys);
  assert.deepEqual(adminKeys, migrateKeys);
});