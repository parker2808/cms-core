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

const BASE = new Date('2026-03-06T00:00:00.000Z');
const postRouteInput = studioRouteInputSchema(z.object({ ping: z.string().min(1) }).strict());
const postActionInput = z.object({ ping: z.string().min(1) }).strict();

test('defineRoute rejects write without Origin header', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: postRouteInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: {
        cookie: sessionCookie(plain),
        [CSRF_HEADER]: csrf,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(response.status, 403);
});

test('defineRoute rejects write when studio origin is unset', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: postRouteInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: null, now: () => BASE },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(response.status, 403);
});

test('defineAction rejects without Origin header', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const headers = new Headers({
    cookie: sessionCookie(owner.plain),
    host: new URL(HTTP_TEST_ORIGIN).host,
    'x-forwarded-proto': 'https',
  });
  const action = defineAction(
    {
      action: 'settings.manage',
      input: postActionInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE, headersForTest: headers },
  );
  const result = (await action(owner.csrf, { ping: 'x' })) as {
    ok: boolean;
    error?: { code: string };
  };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'FORBIDDEN');
});

test('defineAction rejects when studio origin is unset', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const action = defineAction(
    {
      action: 'settings.manage',
      input: postActionInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    {
      db,
      studioOrigin: null,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const result = (await action(owner.csrf, { ping: 'x' })) as {
    ok: boolean;
    error?: { code: string };
  };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'FORBIDDEN');
});