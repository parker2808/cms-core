import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { getRateLimitServiceDb } from '../src/server/db/index.ts';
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
  const key = 'a'.repeat(64);
  await mod.recordRateLimitFailure(getRateLimitServiceDb(db), key);
  assert.ok(
    await db.rateLimitBucket.findUnique({ where: { key } }),
    'mutant must write before threshold',
  );
  void RATE_LIMIT_FAILURE_THRESHOLD;
  sandbox.cleanup();
});

test('fake transaction rolls back audit rows on throw (real repository)', async () => {
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  const { appendAuditLog } = await import('../src/server/audit/audit-repository.ts');
  await assert.rejects(
    () =>
      db.$transaction(async (tx) => {
        await appendAuditLog(
          db,
          { action: 'auth.login.denied', outcome: 'denied', meta: { reason: 'x' } },
          tx as never,
        );
        throw new Error('rollback');
      }),
    /rollback/,
  );
  assert.equal(db.__audits.length, 0);
});

test('mutation: append audit outside transaction leaves row after rollback', async () => {
  const sandbox = createStudioLintSandbox();
  copyAuthMutationTree(sandbox);
  const abs = join(sandbox.studioDir, 'src/server/audit/audit-repository.ts');
  const source = readFileSync(abs, 'utf8');
  writeFileSync(
    abs,
    source.replace('const client = tx ?? db;', 'const client = db; /* mutant: ignore tx */'),
  );
  const href = `${pathToFileURL(abs).href}?mut=${Date.now()}`;
  const mod = (await import(href)) as typeof import('../src/server/audit/audit-repository.ts');
  const db = createAuthTestDb(() => new Date('2026-06-01T12:00:00.000Z'));
  await assert.rejects(
    () =>
      db.$transaction(async (tx) => {
        await mod.appendAuditLog(
          db,
          { action: 'auth.login.denied', outcome: 'denied', meta: { reason: 'x' } },
          tx as never,
        );
        throw new Error('rollback');
      }),
    /rollback/,
  );
  assert.equal(db.__audits.length, 1, 'mutant must persist audit outside rolled-back tx');
  sandbox.cleanup();
});