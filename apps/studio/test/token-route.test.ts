import assert from 'node:assert/strict';
import { test } from 'node:test';

import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  type SeededSession,
  seedSession,
} from './http-test-helpers.ts';

// S4 P8: GET /api/studio/tokens (the real route module, the real wrapper and readTokens; storage is a
// small in-memory fake). The permission rows are in routes-permission-matrix.test.ts. This file covers
// the query shape, the no-store header, and that an unknown key and an unassigned key answer the same.

// The route reads the environment when it is imported, so it is set before the dynamic import below.
const DB_URL = 'mysql://studio-token-route-test';
process.env.DATABASE_URL = DB_URL;
process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;

type Json = Record<string, unknown>;
type Actor = 'anonymous' | 'unassigned' | 'member' | 'owner';
type Handler =(request: never, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const { GET } = (await import('../app/api/studio/tokens/route.ts')) as { GET: Handler };

// Alpha has an override, beta has one too. The beta text colour fails contrast, so its value must never
// reach a member assigned only to alpha.
const BETA_LEAK = '#fefefe';
const PROJECTS: Json[] = [
  { id: 'p-alpha', key: 'alpha', status: 'active' },
  { id: 'p-beta', key: 'beta', status: 'active' },
];
const DRAFTS: Json[] = [
  {
    kind: 'tokens',
    key: 'default',
    scope: 'shared',
    revision: 1,
    doc: { schemaVersion: 1, values: { 'builder-accent': { light: '#1d4ed8' } } },
  },
  {
    kind: 'tokens',
    key: 'default',
    scope: 'alpha',
    revision: 2,
    doc: { schemaVersion: 1, values: { 'builder-accent': { light: '#0f766e' } } },
  },
  {
    kind: 'tokens',
    key: 'default',
    scope: 'beta',
    revision: 3,
    doc: { schemaVersion: 1, values: { 'builder-text': { light: BETA_LEAK } } },
  },
];

function pick(row: Json, select?: Record<string, boolean>): Json {
  if (select === undefined) return { ...row };
  return Object.fromEntries(Object.entries(select).filter(([, on]) => on).map(([field]) => [field, row[field]]));
}

function storage(auth: ReturnType<typeof createAuthTestDb>): StudioDb {
  const project = {
    async findUnique({ where, select }: { where: { key?: string; id?: string }; select?: Record<string, boolean> }) {
      const row = PROJECTS.find((p) => (where.key !== undefined ? p.key === where.key : p.id === where.id));
      return row ? pick(row, select) : null;
    },
    async findMany({
      where,
      select,
    }: {
      where: { status?: string; id?: { in: string[] } };
      select?: Record<string, boolean>;
    }) {
      return PROJECTS.filter((p) => where.status === undefined || p.status === where.status)
        .filter((p) => where.id === undefined || where.id.in.includes(String(p.id)))
        .map((p) => pick(p, select));
    },
  };
  const draft = {
    async findMany({
      where,
      select,
    }: {
      where: { kind: string; key: string; scope: { in: string[] } };
      select?: Record<string, boolean>;
    }) {
      return DRAFTS.filter(
        (d) => d.kind === where.kind && d.key === where.key && where.scope.in.includes(String(d.scope)),
      ).map((d) => pick(d, select));
    },
  };
  return Object.assign(auth, { project, draft }) as unknown as StudioDb;
}

async function withRoute(run: (session: (name: Actor) => Promise<SeededSession | null>) => Promise<void>) {
  const auth = createAuthTestDb(() => new Date());
  const sessions: Record<Actor, SeededSession | null> = {
    anonymous: null,
    unassigned: await seedSession(auth, new Date(), 'member'),
    member: await seedSession(auth, new Date(), 'member', { projects: { 'p-alpha': 'viewer' } }),
    owner: await seedSession(auth, new Date(), 'owner'),
  };
  setSharedStudioDbForTests(storage(auth), DB_URL);
  try {
    await run(async (name) => sessions[name]);
  } finally {
    setSharedStudioDbForTests(undefined);
  }
}

async function call(session: SeededSession | null, url: string): Promise<Response> {
  const headers =
    session === null
      ? new Headers({ host: 'localhost:3000', 'x-forwarded-proto': 'http', origin: HTTP_TEST_ORIGIN })
      : actionHeaders(session.plain, session.csrf);
  const request = asStudioRequest(`${HTTP_TEST_ORIGIN}${url}`, { method: 'GET', headers });
  return GET(request as never, { params: Promise.resolve({}) });
}

test('a member assigned to alpha reads the shared view with no-store, and no beta value', async () => {
  await withRoute(async (session) => {
    const response = await call(await session('member'), '/api/studio/tokens?scope=shared');
    const text = await response.text();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = JSON.parse(text) as { scope: string; contrast: { scope: string }[] };
    assert.equal(body.scope, 'shared');
    assert.deepEqual(
      body.contrast.map((entry) => entry.scope),
      ['shared', 'alpha'],
    );
    assert.equal(text.includes(BETA_LEAK), false, 'an unassigned project override leaked');
  });
});

test('a member assigned to alpha reads the alpha project view, scoped to alpha only', async () => {
  await withRoute(async (session) => {
    const response = await call(await session('member'), '/api/studio/tokens?scope=alpha');
    const text = await response.text();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = JSON.parse(text) as { scope: string; revision: number; override: { values: Json } };
    assert.equal(body.scope, 'alpha');
    assert.equal(body.revision, 2);
    assert.deepEqual(body.override.values, { 'builder-accent': { light: '#0f766e' } });
    assert.equal(text.includes(BETA_LEAK), false);
  });
});

test('an owner reads any active project view', async () => {
  await withRoute(async (session) => {
    const response = await call(await session('owner'), '/api/studio/tokens?scope=beta');
    const body = (await response.json()) as { scope: string; revision: number };

    assert.equal(response.status, 200);
    assert.equal(body.scope, 'beta');
    assert.equal(body.revision, 3);
  });
});

test('an unknown key and an unassigned key give the same 404 body and headers for a member', async () => {
  await withRoute(async (session) => {
    const unknown = await call(await session('member'), '/api/studio/tokens?scope=no-such-project');
    const unassigned = await call(await session('member'), '/api/studio/tokens?scope=beta');

    assert.equal(unknown.status, 404);
    assert.equal(unassigned.status, 404);
    assert.equal(await unknown.text(), await unassigned.text());
    assert.deepEqual(
      [...unknown.headers.entries()].sort(),
      [...unassigned.headers.entries()].sort(),
    );
  });
});

test('an owner gets the same 404 body for an unknown key as a member gets for an unassigned one', async () => {
  await withRoute(async (session) => {
    const ownerUnknown = await call(await session('owner'), '/api/studio/tokens?scope=no-such-project');
    const memberUnassigned = await call(await session('member'), '/api/studio/tokens?scope=beta');

    assert.equal(ownerUnknown.status, 404);
    assert.equal(await ownerUnknown.text(), await memberUnassigned.text());
  });
});

test('a member with no assignment gets 404 for the shared view, the same as for an unknown key', async () => {
  await withRoute(async (session) => {
    const shared = await call(await session('unassigned'), '/api/studio/tokens?scope=shared');
    const unknown = await call(await session('unassigned'), '/api/studio/tokens?scope=no-such-project');

    assert.equal(shared.status, 404);
    assert.equal(await shared.text(), await unknown.text());
  });
});

test('the scope query is required, strict and a valid project key or the literal shared', async () => {
  await withRoute(async (session) => {
    const owner = await session('owner');
    const refused = [
      '/api/studio/tokens',
      '/api/studio/tokens?scope=',
      '/api/studio/tokens?scope=ALPHA',
      '/api/studio/tokens?scope=studio',
      '/api/studio/tokens?scope=shared%20',
      '/api/studio/tokens?scope=alpha&extra=1',
    ];
    for (const url of refused) {
      const response = await call(owner, url);
      assert.equal(response.status, 422, `${url} must be refused before authorization`);
    }
  });
});

test('an anonymous request is 401 before any token read', async () => {
  await withRoute(async (session) => {
    const response = await call(await session('anonymous'), '/api/studio/tokens?scope=shared');
    assert.equal(response.status, 401);
  });
});
