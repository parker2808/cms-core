import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { defineAction } from '../src/server/http/define-action.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { actionHeaders, HTTP_TEST_ORIGIN, seedSession } from './http-test-helpers.ts';

const BASE = new Date('2026-03-04T00:00:00.000Z');
const inputSchema = z.object({ note: z.string().min(1) }).strict();

test('defineAction mirrors route CSRF and validation', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const action = defineAction(
    {
      action: 'settings.manage',
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async ({ input }) => ({ echo: input.note }),
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const ok = await action(owner.csrf, { note: 'hi' });
  assert.deepEqual(ok, { echo: 'hi' });

  const bad = (await action('wrong', { note: 'hi' })) as Response;
  assert.equal(bad.status, 403);
});

test('defineAction FormData _csrf path', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const form = new FormData();
  form.set('_csrf', owner.csrf);
  form.set('input', JSON.stringify({ note: 'form' }));
  const action = defineAction(
    {
      action: 'settings.manage',
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async ({ input }) => input,
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
    },
  );
  const result = await action(form);
  assert.deepEqual(result, { note: 'form' });
});