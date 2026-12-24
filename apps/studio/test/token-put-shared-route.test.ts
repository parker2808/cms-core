import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

// S4 P9a: PUT /api/studio/drafts/tokens/shared/default (the real route, the real wrapper, parseTokenSaveBody
// and saveTokens; storage is an in-memory fake with a draft delegate that counts reads and writes). The
// permission rows are in routes-permission-matrix.test.ts. This file covers the body (refused before any
// token read or write, and the same answer for every signed-in actor), the query, CSRF, origin, the size
// cap, the revision rules, and no-store.

// The route reads the environment when it is imported, so it is set before the dynamic import below.
const DB_URL = 'mysql://studio-token-put-shared-test';
process.env.DATABASE_URL = DB_URL;
process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;

type Json = Record<string, unknown>;
type Actor = 'anonymous' | 'unassigned' | 'editor' | 'owner';
type Handler = (request: never, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const { PUT } = (await import('../app/api/studio/drafts/tokens/shared/default/route.ts')) as { PUT: Handler };

const SEED_VALUES = { 'builder-text': { light: '#101010' } };
const ACCENT_ONLY = { expectedRevision: 3, tokens: [{ name: 'builder-accent', light: '#1d4ed8' }] };

type World = { drafts: Json[]; seq: number; reads: number; writes: number };
let world: World = freshWorld();

function freshWorld(): World {
  return {
    drafts: [
      {
        id: 'd-shared',
        kind: 'tokens',
        scope: 'shared',
        key: 'default',
        revision: 3,
        checksum: 'seed',
        doc: { schemaVersion: 1, values: SEED_VALUES },
      },
    ],
    seq: 0,
    reads: 0,
    writes: 0,
  };
}

function pick(row: Json, select?: Record<string, boolean>): Json {
  if (select === undefined) return { ...row };
  return Object.fromEntries(Object.entries(select).filter(([, on]) => on).map(([field]) => [field, row[field]]));
}

function storage(auth: ReturnType<typeof createAuthTestDb>): StudioDb {
  const draft = {
    async findUnique({
      where,
      select,
    }: {
      where: { kind_scope_key: { kind: string; scope: string; key: string } };
      select?: Record<string, boolean>;
    }) {
      world.reads += 1;
      const key = where.kind_scope_key;
      const row = world.drafts.find((d) => d.kind === key.kind && d.scope === key.scope && d.key === key.key);
      return row ? pick(row, select) : null;
    },
    async create({ data }: { data: Json }) {
      world.writes += 1;
      world.seq += 1;
      world.drafts.push({ id: `d-new-${world.seq}`, ...data });
      return { id: `d-new-${world.seq}` };
    },
    async updateMany({ where, data }: { where: { id: string; revision: number }; data: Json }) {
      const hit = world.drafts.filter((d) => d.id === where.id && d.revision === where.revision);
      if (hit.length > 0) world.writes += 1;
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    },
  };
  const authTransaction = auth.$transaction.bind(auth);
  return Object.assign(auth, {
    draft,
    $transaction: (fn: (tx: object) => Promise<unknown>, options?: { maxWait?: number; timeout?: number }) =>
      authTransaction((tx) =>
        fn(Object.assign(tx, { draft, lockDraft: (key: { kind: string; scope: string; key: string }) => draft.findUnique({ where: { kind_scope_key: key } }) })),
        options),
  }) as unknown as StudioDb;
}

async function withRoute(run: (session: (name: Actor) => Promise<SeededSession | null>) => Promise<void>) {
  // The route reads the real clock, so sessions are seeded live.
  const auth = createAuthTestDb(() => new Date());
  const sessions: Record<Actor, SeededSession | null> = {
    anonymous: null,
    unassigned: await seedSession(auth, new Date(), 'member'),
    editor: await seedSession(auth, new Date(), 'member', { projects: { 'p-alpha': 'editor' } }),
    owner: await seedSession(auth, new Date(), 'owner'),
  };
  world = freshWorld();
  setSharedStudioDbForTests(storage(auth), DB_URL);
  try {
    await run(async (name) => sessions[name]);
  } finally {
    setSharedStudioDbForTests(undefined);
  }
}

type PutOptions = { query?: string; omitCsrf?: boolean; origin?: string; rawBody?: string };

async function put(session: SeededSession | null, body: unknown, options: PutOptions = {}): Promise<Response> {
  let headers: Headers;
  if (session === null) {
    headers = new Headers({
      host: 'localhost:3000',
      'x-forwarded-proto': 'http',
      origin: HTTP_TEST_ORIGIN,
      'content-type': 'application/json',
    });
  } else {
    headers = actionHeaders(session.plain, session.csrf);
    if (options.omitCsrf) {
      for (const name of [...headers.keys()]) {
        if (name.includes('csrf')) headers.delete(name);
      }
    }
  }
  if (options.origin !== undefined) headers.set('origin', options.origin);
  const url = `${HTTP_TEST_ORIGIN}/api/studio/drafts/tokens/shared/default${options.query ?? ''}`;
  const text = options.rawBody ?? JSON.stringify(body);
  const request = asStudioRequest(url, { method: 'PUT', headers, body: text });
  return PUT(request as never, { params: Promise.resolve({}) });
}

function storedShared(): Json {
  return world.drafts.find((d) => d.scope === 'shared')!;
}

test('the owner saves the shared document: 200, no-store, one write, and the stored document is replaced', async () => {
  await withRoute(async (session) => {
    const response = await put(await session('owner'), ACCENT_ONLY);
    const body = (await response.json()) as Json;

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(body, { scope: 'shared', revision: 4, changed: true });
    assert.equal(world.writes, 1);
    assert.equal(storedShared().revision, 4);
    // Replaced, not merged: the seeded builder-text is gone because the body does not name it.
    assert.deepEqual(storedShared().doc, { schemaVersion: 1, values: { 'builder-accent': { light: '#1d4ed8' } } });
  });
});

test('an unchanged document answers changed false, keeps the revision and writes nothing', async () => {
  await withRoute(async (session) => {
    const same = { expectedRevision: 3, tokens: [{ name: 'builder-text', light: '#101010' }] };
    const response = await put(await session('owner'), same);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { scope: 'shared', revision: 3, changed: false });
    assert.equal(world.writes, 0);
    assert.equal(storedShared().revision, 3);
  });
});

test('a stale revision is 409 stale and writes nothing, including when the content is unchanged', async () => {
  await withRoute(async (session) => {
    const owner = await session('owner');
    const changed = await put(owner, { ...ACCENT_ONLY, expectedRevision: 2 });
    assert.equal(changed.status, 409);
    assert.deepEqual(await changed.json(), { error: { code: 'CONFLICT', reason: 'stale' } });

    const unchanged = await put(owner, { expectedRevision: 2, tokens: [{ name: 'builder-text', light: '#101010' }] });
    assert.equal(unchanged.status, 409, 'the revision is checked before the no-change return');
    assert.deepEqual(await unchanged.json(), { error: { code: 'CONFLICT', reason: 'stale' } });

    assert.equal(world.writes, 0);
    assert.equal(storedShared().revision, 3);
  });
});

test('a body the parser refuses is 422 for every signed-in actor, before any token read or write', async () => {
  const refused: unknown[] = [
    { ...ACCENT_ONLY, scope: 'shared' },
    { expectedRevision: 3, tokens: [{ name: 'builder-gone', light: '#000000' }] },
    { expectedRevision: 3, tokens: [{ name: 'constructor', light: '#000000' }] },
    {
      expectedRevision: 3,
      tokens: [
        { name: 'builder-text', light: '#101010' },
        { name: 'builder-text', light: '#202020' },
      ],
    },
    { expectedRevision: 3, tokens: [{ name: 'builder-text', light: 'oklch(. . .)' }] },
    { expectedRevision: 3, tokens: [{ name: 'builder-text', light: '#101010', note: 'x' }] },
    { expectedRevision: -1, tokens: [] },
  ];
  await withRoute(async (session) => {
    for (const body of refused) {
      const texts: string[] = [];
      for (const actor of ['unassigned', 'editor', 'owner'] as const) {
        world = freshWorld();
        const response = await put(await session(actor), body);
        assert.equal(response.status, 422, `${JSON.stringify(body)} as ${actor}`);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        texts.push(await response.text());
        assert.equal(world.reads, 0, 'the body is refused before the service reads a token row');
        assert.equal(world.writes, 0);
      }
      assert.equal(new Set(texts).size, 1, `one answer for every actor: ${JSON.stringify(body)}`);
    }
  });
});

test('an assigned editor and a member with no assignment both get 403 for a valid body, and neither writes', async () => {
  // draft.edit.shared is 403 for any non-owner (P2-R63 matrix), so the route answers before the service runs.
  await withRoute(async (session) => {
    for (const actor of ['editor', 'unassigned'] as const) {
      const response = await put(await session(actor), ACCENT_ONLY);
      assert.equal(response.status, 403, actor);
      assert.deepEqual(await response.json(), { error: { code: 'FORBIDDEN' } });
    }
    assert.equal(world.writes, 0);
    assert.equal(world.reads, 0);
  });
});

test('a missing CSRF token is 403 CSRF_INVALID and writes nothing', async () => {
  await withRoute(async (session) => {
    const response = await put(await session('owner'), ACCENT_ONLY, { omitCsrf: true });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: { code: 'CSRF_INVALID' } });
    assert.equal(world.writes, 0);
  });
});

test('a cross-origin write is 403 and writes nothing', async () => {
  await withRoute(async (session) => {
    const response = await put(await session('owner'), ACCENT_ONLY, { origin: 'http://attacker.test' });
    assert.equal(response.status, 403);
    assert.equal(world.writes, 0);
  });
});

test('a body over 64 KiB is 413 and writes nothing', async () => {
  await withRoute(async (session) => {
    const response = await put(await session('owner'), undefined, { rawBody: 'x'.repeat(65 * 1024) });
    assert.equal(response.status, 413);
    assert.equal(world.writes, 0);
  });
});

test('the query must be empty: a scope in the query is 422, and the body never carries scope', async () => {
  await withRoute(async (session) => {
    const owner = await session('owner');
    const withQuery = await put(owner, ACCENT_ONLY, { query: '?scope=shared' });
    assert.equal(withQuery.status, 422);
    assert.equal(world.writes, 0);
  });
});

test('an anonymous write is 401 and writes nothing', async () => {
  await withRoute(async (session) => {
    const response = await put(await session('anonymous'), ACCENT_ONLY);
    assert.equal(response.status, 401);
    assert.equal(world.writes, 0);
  });
});

test('the declared action is draft.edit.shared, read from the route source', () => {
  // On the shared route draft.edit and draft.edit.shared answer the same for every actor, and saveTokens checks
  // again, so the matrix cannot see a swapped action. This pins the literal in the route file.
  const source = readFileSync(new URL('../app/api/studio/drafts/tokens/shared/default/route.ts', import.meta.url), 'utf8');
  assert.deepEqual(source.match(/action: '[^']*'/g), ["action: 'draft.edit.shared'"]);
});
