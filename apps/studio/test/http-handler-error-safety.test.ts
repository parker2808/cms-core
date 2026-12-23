import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { mapThrownHandlerError } from '../src/server/http/api-response.ts';
import { defineAction } from '../src/server/http/define-action.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import {
  CONFLICT_REASONS,
  StudioHandlerError,
  VALIDATION_REASONS,
} from '../src/server/projects/service-error.ts';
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

function sentinelError(fields: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(`${SENTINEL}-message`), fields);
}

async function postThrowing(error: unknown) {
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
        throw error;
      },
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      logWrite: (input) => logLines.push(formatStructuredLogLine(input)),
    },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  return { response, body: await response.text(), logLines };
}

async function assertBusyResponse(response: Response, body: string) {
  assert.equal(response.status, 409);
  assert.equal(body, '{"error":{"code":"CONFLICT","reason":"busy"}}');
  assert.ok(!body.includes(SENTINEL));
  for (const header of response.headers.values()) {
    assert.ok(!header.includes(SENTINEL));
  }
}

test('E1 StudioHandlerError maps each code and reason to its status and body', async () => {
  const cases: Array<[StudioHandlerError, number, unknown]> = [
    [new StudioHandlerError({ code: 'NOT_FOUND' }), 404, { error: { code: 'NOT_FOUND' } }],
    [new StudioHandlerError({ code: 'FORBIDDEN' }), 403, { error: { code: 'FORBIDDEN' } }],
    ...CONFLICT_REASONS.map((reason): [StudioHandlerError, number, unknown] => [
      new StudioHandlerError({ code: 'CONFLICT', reason }),
      409,
      { error: { code: 'CONFLICT', reason } },
    ]),
    ...VALIDATION_REASONS.map((reason): [StudioHandlerError, number, unknown] => [
      new StudioHandlerError({ code: 'VALIDATION_ERROR', reason }),
      422,
      { error: { code: 'VALIDATION_ERROR', reason } },
    ]),
  ];
  for (const [error, status, expected] of cases) {
    const response = mapThrownHandlerError(error);
    const text = await response.text();
    assert.equal(response.status, status, text);
    assert.deepEqual(JSON.parse(text), expected);
    assert.ok(!text.includes(SENTINEL));
  }
});

test('E1 route logs the mapped status, not 500, for a handler CONFLICT', async () => {
  const { response, body, logLines } = await postThrowing(
    new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' }),
  );
  assert.equal(response.status, 409);
  assert.equal(body, '{"error":{"code":"CONFLICT","reason":"stale"}}');
  const log = JSON.parse(logLines.at(-1) ?? '{}') as { status?: number };
  assert.equal(log.status, 409);
});

test('E2 other errors map to a bare 500 with no message, SQL or values', async () => {
  const otherErrors: unknown[] = [
    sentinelError(),
    sentinelError({ code: 'P2002', meta: { target: SENTINEL } }),
    sentinelError({ code: 'P2010', meta: { code: '1064', message: SENTINEL }, query: `SELECT ${SENTINEL}` }),
    sentinelError({ code: 'NOT_FOUND' }),
    sentinelError({ code: 'CONFLICT', reason: 'stale' }),
  ];
  for (const error of otherErrors) {
    const response = mapThrownHandlerError(error);
    const text = await response.text();
    assert.equal(response.status, 500);
    assert.equal(text, '{"error":{"code":"UNAVAILABLE"}}');
    assert.ok(!text.includes(SENTINEL));
  }
});

// Real adapter shape (Prisma 7.10.1 with @prisma/adapter-mariadb 7.10.1): the driver error sits at
// meta.driverAdapterError, and its cause holds the adapter kind and originalCode.
function adapterMeta(cause: Record<string, unknown>): Record<string, unknown> {
  return {
    driverAdapterError: Object.assign(new Error(`${SENTINEL}-adapter`), {
      name: 'DriverAdapterError',
      cause: { ...cause, originalMessage: SENTINEL },
    }),
  };
}

test('busy P2034 write conflict maps to 409 busy with no message', async () => {
  const response = mapThrownHandlerError(sentinelError({ code: 'P2034' }));
  await assertBusyResponse(response, await response.text());
});

test('busy P2028 transaction API error maps to 409 busy with no message', async () => {
  const response = mapThrownHandlerError(sentinelError({ code: 'P2028' }));
  await assertBusyResponse(response, await response.text());
});

test('busy ORM deadlock: P2034, kind TransactionWriteConflict, originalCode 1213', async () => {
  const response = mapThrownHandlerError(
    sentinelError({ code: 'P2034', meta: adapterMeta({ kind: 'TransactionWriteConflict', originalCode: '1213' }) }),
  );
  await assertBusyResponse(response, await response.text());
});

test('busy raw deadlock: P2010, kind TransactionWriteConflict, originalCode 1213', async () => {
  const response = mapThrownHandlerError(
    sentinelError({ code: 'P2010', meta: adapterMeta({ kind: 'TransactionWriteConflict', originalCode: '1213' }) }),
  );
  await assertBusyResponse(response, await response.text());
});

test('busy ORM lock wait: P2039, kind mysql, code 1205 and originalCode "1205"', async () => {
  const response = mapThrownHandlerError(
    sentinelError({ code: 'P2039', meta: adapterMeta({ kind: 'mysql', code: 1205, originalCode: '1205' }) }),
  );
  await assertBusyResponse(response, await response.text());
});

test('busy raw lock wait: P2010, kind mysql, code 1205', async () => {
  const response = mapThrownHandlerError(
    sentinelError({ code: 'P2010', meta: adapterMeta({ kind: 'mysql', code: 1205, originalCode: '1205' }) }),
  );
  await assertBusyResponse(response, await response.text());
});

test('busy raw write conflict: P2010 with originalCode "9007" and no numeric code', async () => {
  const response = mapThrownHandlerError(
    sentinelError({ code: 'P2010', meta: adapterMeta({ kind: 'mysql', originalCode: '9007' }) }),
  );
  await assertBusyResponse(response, await response.text());
});

test('busy route: real ORM lock wait maps to 409 and logs 409 without the message', async () => {
  const { response, body, logLines } = await postThrowing(
    sentinelError({ code: 'P2039', meta: adapterMeta({ kind: 'mysql', code: 1205, originalCode: '1205' }) }),
  );
  await assertBusyResponse(response, body);
  const log = JSON.parse(logLines.at(-1) ?? '{}') as { status?: number };
  assert.equal(log.status, 409);
  assert.ok(!logLines.join('').includes(SENTINEL));
});

test('E2 real non-busy adapter shapes stay a bare 500', async () => {
  const otherErrors: unknown[] = [
    sentinelError({ code: 'P2039', meta: adapterMeta({ kind: 'mysql', code: 1054, originalCode: '1054' }) }),
    sentinelError({ code: 'P2010', meta: adapterMeta({ kind: 'mysql', code: 1064, originalCode: '1064' }) }),
    sentinelError({ code: 'P2002', meta: adapterMeta({ kind: 'UniqueConstraintViolation', originalCode: '1062' }) }),
    sentinelError({ code: 'P2037', meta: adapterMeta({ kind: 'TooManyConnections', originalCode: '1040' }) }),
  ];
  for (const error of otherErrors) {
    const response = mapThrownHandlerError(error);
    const text = await response.text();
    assert.equal(response.status, 500);
    assert.equal(text, '{"error":{"code":"UNAVAILABLE"}}');
    assert.ok(!text.includes(SENTINEL));
  }
});

test('E2 a busy code in a plain message, beyond the traversal bound, or in a cycle stays a 500', async () => {
  const cyclic: Record<string, unknown> = { code: 'P2010' };
  cyclic.cause = cyclic;
  const otherErrors: unknown[] = [
    new Error('Deadlock found when trying to get lock; errno 1213'),
    sentinelError({ code: 'P2010', meta: { driverAdapterError: { cause: { cause: { originalCode: '1213' } } } } }),
    cyclic,
  ];
  for (const error of otherErrors) {
    const response = mapThrownHandlerError(error);
    const text = await response.text();
    assert.equal(response.status, 500);
    assert.equal(text, '{"error":{"code":"UNAVAILABLE"}}');
  }
});

test('E2 a throwing getter is contained: bare 500, no throw', async () => {
  const error = sentinelError({ code: 'P2010' });
  Object.defineProperty(error, 'meta', {
    get() {
      throw new Error(`${SENTINEL}-getter`);
    },
  });
  const response = mapThrownHandlerError(error);
  const text = await response.text();
  assert.equal(response.status, 500);
  assert.equal(text, '{"error":{"code":"UNAVAILABLE"}}');
});