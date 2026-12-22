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
      /studio\.strict_input_required.*must be z\.object\(\)\.strict\(\)/,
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

const walkRoot = (field: z.ZodType) => z.object({ value: field }).strict();
const walkRejects = (field: z.ZodType) =>
  assert.throws(
    () => assertStrictRouteInputSchema(walkRoot(field), 'walk'),
    /studio\.strict_input_required/,
  );
const walkAccepts = (field: z.ZodType) =>
  assert.doesNotThrow(() => assertStrictRouteInputSchema(walkRoot(field), 'walk'));

test('strict walk rejects a loose, strip or catchall object at every nesting position (G1b)', () => {
  const bads: z.ZodType<{ b: string }>[] = [
    z.object({ b: z.string() }),
    z.looseObject({ b: z.string() }),
    z.object({ b: z.string() }).strict().catchall(z.string()),
  ];
  const strict = z.object({ b: z.string() }).strict();
  for (const bad of bads) {
    walkRejects(bad);
    walkRejects(z.array(bad));
    walkRejects(z.tuple([bad]));
    walkRejects(z.tuple([z.string()], bad));
    walkRejects(z.union([bad, z.string()]));
    walkRejects(z.intersection(bad, strict));
    walkRejects(z.intersection(strict, bad));
    walkRejects(bad.optional());
    walkRejects(bad.nullable());
    walkRejects(bad.default({ b: 'x' }));
    walkRejects(z.lazy(() => bad));
  }
  walkRejects(strict.pipe(z.object({ b: z.string() })));
  walkRejects(strict.pipe(z.looseObject({ b: z.string() })));
});

test('strict walk rejects any, unknown, record, map and custom fields (G1b)', () => {
  walkRejects(z.any());
  walkRejects(z.unknown());
  walkRejects(z.record(z.string(), z.string()));
  walkRejects(z.map(z.string(), z.string()));
  walkRejects(z.custom<string>(() => true));
});

test('strict walk rejects catch, z.preprocess and a loose pipe input (G1b)', () => {
  walkRejects(z.string().catch('x'));
  walkRejects(z.preprocess((value) => value, z.object({ a: z.string() }).strict()));
  walkRejects(z.object({ a: z.string() }).pipe(z.object({ a: z.string() }).strict()));
});

test('strict walk stops a lazy that builds a new schema on every call (depth cap, G1b)', () => {
  const fresh = (): z.ZodType => z.lazy(() => z.object({ next: fresh() }).strict());
  walkRejects(fresh());
});

test('strict walk names the offending field path in the error (G1b)', () => {
  assert.throws(
    () =>
      assertStrictRouteInputSchema(
        walkRoot(z.array(z.object({ meta: z.looseObject({}) }).strict())),
        'walk',
      ),
    /studio\.strict_input_required at value\[\]\.meta/,
  );
});

test('strict walk accepts strict nesting, wrappers, coercion, transforms and refinements (G1b)', () => {
  const strict = z.object({ a: z.string() }).strict();
  walkAccepts(strict);
  walkAccepts(z.strictObject({ a: z.string() }));
  walkAccepts(z.array(strict));
  walkAccepts(z.union([strict, z.string()]));
  walkAccepts(z.tuple([strict], strict));
  walkAccepts(z.intersection(strict, z.object({ b: z.string() }).strict()));
  walkAccepts(z.string().optional());
  walkAccepts(z.string().nullable());
  walkAccepts(z.string().default('x'));
  walkAccepts(z.string().readonly());
  walkAccepts(strict.readonly());
  walkAccepts(z.coerce.number());
  walkAccepts(z.string().transform((value) => value.length));
  walkAccepts(z.string().refine((value) => value !== 'x'));
  walkAccepts(z.object({}).strict());
  walkAccepts(strict.pipe(z.object({ a: z.string() }).strict()));
});

test('strict walk accepts a recursive strict tree through z.lazy (G1b)', () => {
  const tree: z.ZodType = z.lazy(() =>
    z.object({ name: z.string(), children: z.array(tree) }).strict(),
  );
  walkAccepts(tree);
});