import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { RATE_LIMIT_FAILURE_THRESHOLD } from '../src/server/ratelimit/rate-limit-bucket.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { copyAuthMutationTree, createStudioLintSandbox } from './auth-temp-sandbox.ts';

test('mutation: rate limit DB write below threshold breaks unit proof', async () => {
  const sandbox = createStudioLintSandbox();
  copyAuthMutationTree(sandbox);
  const abs = join(sandbox.studioDir, 'src/server/ratelimit/rate-limit-bucket.ts');
  const source = readFileSync(abs, 'utf8');
  writeFileSync(
    abs,
    source.replace(
      'if (failures < RATE_LIMIT_FAILURE_THRESHOLD) {\n    return;\n  }',
      '/* mutant: always write */\n  if (false) {\n    return;\n  }',
    ),
  );
  const href = `${pathToFileURL(abs).href}?mut=${Date.now()}`;
  const mod = (await import(href)) as typeof import('../src/server/ratelimit/rate-limit-bucket.ts');
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  await mod.recordRateLimitFailure(db, 'a'.repeat(64));
  assert.equal(
    (await db.rateLimitBucket.findMany()).length,
    1,
    'mutant must write before threshold',
  );
  void RATE_LIMIT_FAILURE_THRESHOLD;
  sandbox.cleanup();
});