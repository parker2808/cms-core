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
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-06T12:00:00.000Z');
const strictActionInput = z.object({ ping: z.string().min(1) }).strict();
const looseActionInput = z.object({ ping: z.string().min(1) });
const strictRouteInput = studioRouteInputSchema(z.object({ ping: z.string().min(1) }).strict());

test('assertStrictRouteInputSchema rejects non-strict object', () => {
  assert.throws(() => assertStrictRouteInputSchema(looseActionInput, 'probe'), /strict/);
});

test('defineRoute rejects flat non-structured input schema', () => {
  const db = createAuthTestDb(() => BASE);
  assert.throws(
    () =>
      defineRoute(
        {
          action: 'settings.manage',
          methods: ['POST'],
          // @ts-expect-error flat route schemas are rejected at definition time
          input: strictActionInput,
          resolveResource: () => ({}),
          handler: async () => ({ ok: true }),
        },
        { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
      ),
    /route_input_required|strict/,
  );
});

test('defineRoute rejects non-strict body part at definition time', () => {
  const db = createAuthTestDb(() => BASE);
  const looseBodyRoute = studioRouteInputSchema(z.object({ ping: z.string().min(1) }));
  assert.throws(
    () =>
      defineRoute(
        {
          action: 'settings.manage',
          methods: ['POST'],
          input: looseBodyRoute,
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
          input: looseActionInput,
          resolveResource: () => ({}),
          handler: async () => ({ ok: true }),
        },
        { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
      ),
    /strict/,
  );
});

test('defineRoute returns 422 for unknown JSON fields in body', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: strictRouteInput,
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

const routeDefineOpts = (db: ReturnType<typeof createAuthTestDb>) => ({
  db,
  studioOrigin: HTTP_TEST_ORIGIN,
  now: () => BASE,
});

const routeSkeleton = {
  action: 'settings.manage' as const,
  methods: ['POST'] as const,
  resolveResource: () => ({}),
  handler: async () => ({ ok: true }),
};

test('defineRoute rejects non-ZodObject top-level input at definition time (F1)', () => {
  const db = createAuthTestDb(() => BASE);
  const opts = routeDefineOpts(db);
  const reject = (input: unknown) => {
    assert.throws(
      () => defineRoute({ ...routeSkeleton, input: input as never }, opts),
      /route_input_required/,
    );
  };
  reject(z.any());
  reject(z.unknown());
  reject(z.record(z.string(), z.unknown()));
  reject(
    z
      .object({
        query: z.object({}).strict(),
        params: z.object({}).strict(),
        body: z.object({ ping: z.string().min(1) }).strict(),
      })
      .strict()
      .transform((value) => value),
  );
  reject(
    z
      .object({
        query: z.object({}).strict(),
        params: z.object({}).strict(),
        body: z.object({ ping: z.string().min(1) }).strict(),
      })
      .strict()
      .pipe(
        z.object({
          query: z.object({}).strict(),
          params: z.object({}).strict(),
          body: z.object({ ping: z.string().min(1) }).strict(),
        }),
      ),
  );
});

test('defineRoute accepts studioRouteInputSchema with strict body (F1 control)', () => {
  const db = createAuthTestDb(() => BASE);
  defineRoute(
    {
      ...routeSkeleton,
      input: strictRouteInput,
    },
    routeDefineOpts(db),
  );
});

test('defineAction returns VALIDATION_ERROR for unknown fields', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const action = defineAction(
    {
      action: 'settings.manage',
      input: strictActionInput,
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

test('defineRoute rejects a body that declares projectId, required or optional (P2-R63)', () => {
  const db = createAuthTestDb(() => BASE);
  assert.throws(
    () =>
      defineRoute(
        {
          ...routeSkeleton,
          input: studioRouteInputSchema(
            z.object({ ping: z.string().min(1), projectId: z.string().min(1) }).strict(),
          ),
        },
        routeDefineOpts(db),
      ),
    /must not declare "projectId"/,
  );
  assert.throws(
    () =>
      defineRoute(
        {
          ...routeSkeleton,
          input: studioRouteInputSchema(
            z.object({ ping: z.string().min(1), projectId: z.string().min(1).optional() }).strict(),
          ),
        },
        routeDefineOpts(db),
      ),
    /must not declare "projectId"/,
  );
});

test('defineRoute accepts projectId in query and params (P2-R63)', () => {
  const db = createAuthTestDb(() => BASE);
  defineRoute(
    {
      ...routeSkeleton,
      input: studioRouteInputSchema(
        z.object({ ping: z.string().min(1) }).strict(),
        z.object({ projectId: z.string().min(1) }).strict(),
        z.object({ projectId: z.string().min(1) }).strict(),
      ),
    },
    routeDefineOpts(db),
  );
});

test('defineRoute rejects catchall or loose route parts that the strict probe passes (P2-R63)', () => {
  const db = createAuthTestDb(() => BASE);
  const opts = routeDefineOpts(db);
  const rejectInput = (input: unknown) => {
    assert.throws(
      () => defineRoute({ ...routeSkeleton, input: input as never }, opts),
      /must be z\.object\(\)\.strict\(\)/,
    );
  };
  rejectInput(
    studioRouteInputSchema(z.object({ ping: z.string().min(1) }).strict().catchall(z.string())),
  );
  rejectInput(studioRouteInputSchema(z.object({}).strict().catchall(z.string())));
  rejectInput(
    studioRouteInputSchema(
      z.looseObject({ ping: z.string().min(1) }).refine((value) => value.ping !== 'x'),
    ),
  );
  rejectInput(
    studioRouteInputSchema(
      z.object({ ping: z.string().min(1) }).strict(),
      z.looseObject({ q: z.string().min(1) }).refine((value) => value.q !== 'x'),
    ),
  );
  rejectInput(
    studioRouteInputSchema(
      z.object({ ping: z.string().min(1) }).strict(),
      z.object({ q: z.string().min(1) }).strict(),
      z.looseObject({ p: z.string().min(1) }).refine((value) => value.p !== 'x'),
    ),
  );
});

test('defineRoute accepts strict body variants that keep catchall never (P2-R63)', () => {
  const db = createAuthTestDb(() => BASE);
  const opts = routeDefineOpts(db);
  const accept = (body: z.ZodObject) => {
    defineRoute({ ...routeSkeleton, input: studioRouteInputSchema(body) }, opts);
  };
  accept(z.object({ ping: z.string().min(1) }).strict());
  accept(z.strictObject({ ping: z.string().min(1) }));
  accept(z.object({ ping: z.string().min(1) }).strict().refine((value) => value.ping !== 'x'));
  accept(z.object({ ping: z.string().min(1) }).strict().extend({ note: z.string().optional() }));
});

test('defineAction still accepts projectId in its input (P2-R63 is route-only)', () => {
  const db = createAuthTestDb(() => BASE);
  defineAction(
    {
      action: 'settings.manage',
      input: z.object({ projectId: z.string().min(1) }).strict(),
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
});