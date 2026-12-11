import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { CSRF_HEADER } from '../src/server/http/csrf-verify.ts';
import { defineAction } from '../src/server/http/define-action.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  seedSession,
  sessionCookie,
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-04-02T00:00:00.000Z');
const routeInput = studioRouteInputSchema(z.object({ ping: z.string() }).strict());
const actionInput = z.object({ note: z.string() }).strict();

test('defineRoute returns 503 when session load hits DB error', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const original = db.session.findUnique.bind(db.session);
  (db.session as unknown as { findUnique: () => Promise<never> }).findUnique = async () => {
    throw new Error('db down');
  };
  let handlerCalled = false;
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: routeInput,
      resolveResource: () => ({}),
      handler: async () => {
        handlerCalled = true;
        return { ok: true };
      },
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
      method: 'POST',
      headers: {
        origin: HTTP_TEST_ORIGIN,
        cookie: sessionCookie(plain),
        [CSRF_HEADER]: csrf,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  db.session.findUnique = original;
  assert.equal(response.status, 503);
  assert.equal(handlerCalled, false);
});

test('defineAction returns UNAVAILABLE when session load hits DB error', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const original = db.session.findUnique.bind(db.session);
  (db.session as unknown as { findUnique: () => Promise<never> }).findUnique = async () => {
    throw new Error('db down');
  };
  let handlerCalled = false;
  const action = defineAction(
    {
      action: 'settings.manage',
      input: actionInput,
      resolveResource: () => ({}),
      handler: async () => {
        handlerCalled = true;
        return { ok: true };
      },
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const result = (await action(owner.csrf, { note: 'hi' })) as {
    ok: boolean;
    error?: { code: string };
  };
  db.session.findUnique = original;
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'UNAVAILABLE');
  assert.equal(handlerCalled, false);
});