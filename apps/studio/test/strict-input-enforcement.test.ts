import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { defineAction } from '../src/server/http/define-action.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { assertStrictRouteInputSchema } from '../src/server/http/strict-input-schema.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  seedSession,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-06T12:00:00.000Z');
const strictInput = z.object({ ping: z.string().min(1) }).strict();
const looseInput = z.object({ ping: z.string().min(1) });

test('assertStrictRouteInputSchema rejects non-strict object', () => {
  assert.throws(() => assertStrictRouteInputSchema(looseInput, 'probe'), /strict/);
});

test('defineRoute rejects non-strict input schema at definition time', () => {
  const db = createAuthTestDb(() => BASE);
  assert.throws(
    () =>
      defineRoute(
        {
          action: 'settings.manage',
          methods: ['POST'],
          input: looseInput,
          resolveResource: () => ({}),
          handler: async () => ({ ok: true }),
        },
        { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
      ),
    /strict/,
  );
});

test('defineAction rejects non-strict input schema at definition time', () => {
  const db = createAuthTestDb(() => BASE);
  assert.throws(
    () =>
      defineAction(
        {
          action: 'settings.manage',
          input: looseInput,
          resolveResource: () => ({}),
          handler: async () => ({ ok: true }),
        },
        { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
      ),
    /strict/,
  );
});

test('defineRoute returns 422 for unknown JSON fields', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: strictInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf),
      body: JSON.stringify({ ping: 'ok', extra: true }),
    }),
  );
  assert.equal(response.status, 422);
});

test('defineAction returns VALIDATION_ERROR for unknown fields', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const action = defineAction(
    {
      action: 'settings.manage',
      input: strictInput,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const result = (await action(owner.csrf, {
    ping: 'ok',
    extra: true,
  } as never)) as { ok: boolean; error?: { code: string } };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'VALIDATION_ERROR');
});