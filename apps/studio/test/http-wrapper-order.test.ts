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
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-07T00:00:00.000Z');
const routeInput = studioRouteInputSchema(z.object({ ping: z.string() }).strict());
const actionInput = z.object({ ping: z.string() }).strict();

test('defineRoute: no session wins before Origin/CSRF/validation', async () => {
  const db = createAuthTestDb(() => BASE);
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: routeInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
      method: 'POST',
      headers: { origin: 'https://evil.example', [CSRF_HEADER]: 'x' },
      body: '{not-json',
    }),
  );
  assert.equal(response.status, 401);
});

test('defineRoute: bad Origin wins before validation when authenticated', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: routeInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        cookie: actionHeaders(plain, csrf).get('cookie')!,
        [CSRF_HEADER]: csrf,
      },
      body: JSON.stringify({ ping: 'x', extra: true }),
    }),
  );
  assert.equal(response.status, 403);
});

test('defineRoute: bad CSRF wins before 422 invalid JSON', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain } = await seedSession(db, BASE, 'owner');
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: routeInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const headers = actionHeaders(plain, 'wrong-csrf');
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, {
      method: 'POST',
      headers,
      body: '{bad-json',
    }),
  );
  assert.equal(response.status, 403);
});

test('defineAction: session before Origin (cross-origin unauthenticated shape)', async () => {
  const db = createAuthTestDb(() => BASE);
  const action = defineAction(
    {
      action: 'settings.manage',
      input: actionInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: new Headers({ origin: 'https://evil.example', host: 'localhost:3000' }),
    },
  );
  const result = (await action('token', { ping: 'x' })) as { ok: boolean; error?: { code: string } };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'UNAUTHORIZED');
});

test('defineAction: Origin before CSRF before validation', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const badOriginAction = defineAction(
    {
      action: 'settings.manage',
      input: actionInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(plain, csrf, { origin: 'https://evil.example' }),
    },
  );
  const badOrigin = (await badOriginAction(csrf, { ping: 'x' })) as {
    ok: boolean;
    error?: { code: string };
  };
  assert.equal(badOrigin.error?.code, 'FORBIDDEN');

  const badCsrfAction = defineAction(
    {
      action: 'settings.manage',
      input: actionInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(plain, 'wrong-csrf'),
    },
  );
  const badCsrf = (await badCsrfAction('wrong-csrf', { ping: 'x' })) as {
    ok: boolean;
    error?: { code: string };
  };
  assert.equal(badCsrf.error?.code, 'CSRF_INVALID');
});