import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { mapThrownHandlerError } from '../src/server/http/api-response.ts';
import { defineAction } from '../src/server/http/define-action.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { formatStructuredLogLine } from '../src/server/structured-log.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  seedSession,
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-06T18:00:00.000Z');
const SENTINEL = 'studio-sentinel-stack-leak-xyzzy';
const routeInputSchema = studioRouteInputSchema(z.object({ ping: z.string().min(1) }).strict());
const actionInputSchema = z.object({ ping: z.string().min(1) }).strict();

function throwSentinel(): never {
  const error = new Error(`${SENTINEL}-message`);
  error.stack = `${SENTINEL}-stack\n    at evil.ts:1:1`;
  throw error;
}

test('mapThrownHandlerError never exposes thrown message or stack', async () => {
  const response = mapThrownHandlerError(
    Object.assign(new Error(`${SENTINEL}-msg`), {
      stack: `${SENTINEL}-stack-trace`,
    }),
  );
  const text = await response.text();
  assert.ok(!text.includes(SENTINEL));
  for (const header of response.headers.values()) {
    assert.ok(!header.includes(SENTINEL));
  }
});

test('defineRoute handler throw does not leak sentinel to body, headers, or logs', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const logLines: string[] = [];
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: routeInputSchema,
      resolveResource: () => ({}),
      handler: async () => {
        throwSentinel();
      },
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      logWrite: (input) => logLines.push(formatStructuredLogLine(input)),
      mapHandlerError: mapThrownHandlerError,
    },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  const body = await response.text();
  assert.equal(response.status, 500);
  assert.ok(!body.includes(SENTINEL));
  for (const header of response.headers.values()) {
    assert.ok(!header.includes(SENTINEL));
  }
  assert.ok(logLines.length > 0);
  assert.ok(!logLines.join('').includes(SENTINEL));
});

test('defineAction handler throw does not leak sentinel to result or logs', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const logLines: string[] = [];
  const action = defineAction(
    {
      action: 'settings.manage',
      input: actionInputSchema,
      resolveResource: () => ({}),
      handler: async () => {
        throwSentinel();
      },
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      headersForTest: actionHeaders(owner.plain, owner.csrf),
      logWrite: (input) => logLines.push(formatStructuredLogLine(input)),
    },
  );
  const result = (await action(owner.csrf, { ping: 'x' })) as {
    ok: boolean;
    error?: { code: string };
  };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'UNAVAILABLE');
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(SENTINEL));
  assert.ok(logLines.length > 0);
  assert.ok(!logLines.join('').includes(SENTINEL));
});