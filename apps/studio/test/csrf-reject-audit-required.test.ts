import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

import { defineRoute } from '../src/server/http/define-route.ts';
import { RATE_LIMIT_FAILURE_THRESHOLD } from '../src/server/ratelimit/rate-limit-bucket.ts';
import { resetRateLimitMemoryForTests } from '../src/server/ratelimit/rate-limit-bucket.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { copyAuthMutationTree, createStudioLintSandbox } from './auth-temp-sandbox.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  seedSession,
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-04-03T00:00:00.000Z');
const input = studioRouteInputSchema(z.object({ ping: z.string() }).strict());

async function rejectOnce(sandboxDir: string | null): Promise<number> {
  const db = createAuthTestDb(() => BASE);
  const { plain } = await seedSession(db, BASE, 'owner');
  const href = sandboxDir
    ? `${pathToFileURL(join(sandboxDir, 'src/server/http/define-route.ts')).href}?a=${Date.now()}`
    : null;
  const { defineRoute: defineRouteImpl } = href
    ? ((await import(href)) as typeof import('../src/server/http/define-route.ts'))
    : { defineRoute };
  const route = defineRouteImpl(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
      method: 'POST',
      headers: actionHeaders(plain, 'bad-csrf'),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  const audits = await db.auditLog.findMany({ where: { action: 'csrf.reject' } });
  return audits.length;
}

function patchDefineRoute(sandboxDir: string, from: string, to: string) {
  const abs = join(sandboxDir, 'src/server/http/define-route.ts');
  const source = readFileSync(abs, 'utf8');
  if (!source.includes(from)) throw new Error('anchor missing for csrf audit mutant');
  writeFileSync(abs, source.replace(from, to));
}

test('csrf.reject writes first audit row (appendAuditLog required)', async () => {
  resetRateLimitMemoryForTests();
  const count = await rejectOnce(null);
  assert.equal(count, 1);
  assert.equal(RATE_LIMIT_FAILURE_THRESHOLD, 5);
});

test('mutation: skipping csrf.reject appendAuditLog leaves zero audits', async () => {
  const sandbox = createStudioLintSandbox();
  try {
    copyAuthMutationTree(sandbox);
    patchDefineRoute(
      sandbox.studioDir,
      'if (await shouldAppendCsrfRejectAudit(db, session.actor.memberId, now)) {',
      'if (false && await shouldAppendCsrfRejectAudit(db, session.actor.memberId, now)) {',
    );
    const count = await rejectOnce(sandbox.studioDir);
    assert.equal(count, 0, 'mutant must skip csrf.reject audit');
  } finally {
    sandbox.cleanup();
  }
});