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
  const ok = (await action(owner.csrf, { note: 'hi' })) as {
    ok: boolean;
    data?: { echo: string };
  };
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.data, { echo: 'hi' });

  const bad = (await action('wrong', { note: 'hi' })) as {
    ok: boolean;
    error?: { code: string };
  };
  assert.equal(bad.ok, false);
  assert.equal(bad.error?.code, 'CSRF_INVALID');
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
  const result = (await action(form)) as { ok: boolean; data?: { note: string } };
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { note: 'form' });
});

test('defineAction FormData plain fields omit _csrf from parse input', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const form = new FormData();
  form.set('_csrf', owner.csrf);
  form.set('note', 'plain');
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
  const result = (await action(form)) as { ok: boolean; data?: { note: string } };
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { note: 'plain' });
});

test('defineAction FormData rejects unknown extra field with 422', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const form = new FormData();
  form.set('_csrf', owner.csrf);
  form.set('note', 'ok');
  form.set('extra', 'nope');
  const action = defineAction(
    {
      action: 'settings.manage',
      input: inputSchema,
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
  const result = (await action(form)) as { ok: boolean; error?: { code: string } };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'VALIDATION_ERROR');
});