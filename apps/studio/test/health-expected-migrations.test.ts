import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { EXPECTED_MIGRATION_NAMES } from '../src/server/health/expected-migrations.ts';
import { studioRoot } from './auth-temp-sandbox.ts';

test('row 4: expected migration list equals the prisma/migrations directories on disk', () => {
  const dir = join(studioRoot, '..', '..', 'prisma', 'migrations');
  const onDisk = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual([...EXPECTED_MIGRATION_NAMES].sort(), onDisk);
});
