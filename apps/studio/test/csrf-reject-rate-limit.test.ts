import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { getRateLimitServiceDb } from '../src/server/db/index.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { RATE_LIMIT_FAILURE_THRESHOLD } from '../src/server/ratelimit/rate-limit-bucket.ts';
import { resetRateLimitMemoryForTests } from '../src/server/ratelimit/rate-limit-bucket.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  seedSession,
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-06T00:00:00.000Z');
const input = studioRouteInputSchema(z.object({ ping: z.string() }).strict());

test('csrf.reject audit rows are rate-limited', async () => {
  resetRateLimitMemoryForTests();
  const db = createAuthTestDb(() => BASE);
  const { plain } = await seedSession(db, BASE, 'owner');
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const first = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
      method: 'POST',
      headers: actionHeaders(plain, 'wrong'),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(first.status, 403);
  const afterFirst = await db.auditLog.findMany({ where: { action: 'csrf.reject' } });
  assert.equal(afterFirst.length, 1);

  const attempts = RATE_LIMIT_FAILURE_THRESHOLD + 3;
  for (let i = 1; i < attempts; i += 1) {
    const response = await route.POST!(
      asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
        method: 'POST',
        headers: actionHeaders(plain, 'wrong'),
        body: JSON.stringify({ ping: 'x' }),
      }),
    );
    assert.equal(response.status, 403);
  }
  const audits = await db.auditLog.findMany({ where: { action: 'csrf.reject' } });
  assert.equal(audits.length, RATE_LIMIT_FAILURE_THRESHOLD);
  void getRateLimitServiceDb(db);
});