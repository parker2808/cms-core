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

// S4 P9b: PUT /api/studio/drafts/tokens/[scope]/default (the real route, the real wrapper, parseTokenSaveBody
// and saveTokens; storage is an in-memory fake with project, draft and lockProject). The permission rows are
// in routes-permission-matrix.test.ts. This file covers the path key, a body refused the same way for every
// actor and key, the X4 404 for an unknown and an unassigned key, the revision rules, the archived 409, the
// shared document staying untouched, the query, CSRF, origin, the size cap, and the declared action.

// The route reads the environment when it is imported, so it is set before the dynamic import below.
const DB_URL = 'mysql://studio-token-put-project-test';
process.env.DATABASE_URL = DB_URL;
process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;

type Json = Record<string, unknown>;
type Actor = 'anonymous' | 'unassigned' | 'viewer' | 'editor' | 'owner';
type Handler = (request: never, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const { PUT } = (await import('../app/api/studio/drafts/tokens/[scope]/default/route.ts')) as { PUT: Handler };
const ROUTE_SOURCE = new URL('../app/api/studio/drafts/tokens/[scope]/default/route.ts', import.meta.url);

// alpha is assigned to the editor and viewer in withRoute; beta is a project no session is assigned to.
const ACCENT_ONLY = { expectedRevision: 2, tokens: [{ name: 'builder-accent', light: '#1d4ed8' }] };
const CLEAN_ALPHA = { expectedRevision: 2, tokens: [{ name: 'builder-accent', light: '#0f766e' }] };
const SHARED_DOC = { schemaVersion: 1, values: { 'builder-text': { light: '#101010' } } };

type AlphaSeed = 'none' | 'clean' | 'orphan';
type WorldOptions = { alpha?: AlphaSeed; archived?: boolean };
type World = {
  projects: Json[];
  drafts: Json[];
  seq: number;
  keyLookups: number;
  reads: number;
  writes: number;
};
let world: World = freshWorld();

function freshWorld({ alpha = 'clean', archived = false }: WorldOptions = {}): World {
  const alphaValues: Json = { 'builder-accent': { light: '#0f766e' } };
  if (alpha === 'orphan') alphaValues['builder-gone'] = { light: '#000000' };
  const drafts: Json[] = [
    {
      id: 'd-shared',
      kind: 'tokens',
      scope: 'shared',
      key: 'default',
      revision: 3,
      checksum: 'seed',
      doc: SHARED_DOC,
    },
  ];
  if (alpha !== 'none') {
    drafts.push({
      id: 'd-alpha',
      kind: 'tokens',
      scope: 'alpha',
      key: 'default',
      revision: 2,
      checksum: 'seed',
      doc: { schemaVersion: 1, values: alphaValues },
    });
  }
  return {
    projects: [
      { id: 'p-alpha', key: 'alpha', status: archived ? 'archived' : 'active' },
      { id: 'p-beta', key: 'beta', status: 'active' },
    ],
    drafts,
    seq: 0,
    keyLookups: 0,
    reads: 0,
    writes: 0,
  };
}

function storedRow(scope: string): Json | undefined {
  return world.drafts.find((d) => d.scope === scope);
}

function pick(row: Json, select?: Record<string, boolean>): Json {
  if (select === undefined) return { ...row };
  return Object.fromEntries(Object.entries(select).filter(([, on]) => on).map(([field]) => [field, row[field]]));
}

function storage(auth: ReturnType<typeof createAuthTestDb>): StudioDb {
  const project = {
    async findUnique({ where, select }: { where: { key?: string; id?: string }; select?: Record<string, boolean> }) {
      // Only the key lookup is counted: that is the path resolution the body gate must come before.
      if (where.key !== undefined) world.keyLookups += 1;
      const row = world.projects.find((p) => (where.key !== undefined ? p.key === where.key : p.id === where.id));
      return row ? pick(row, select) : null;
    },
    async findMany({ where, select }: { where: { status?: string }; select?: Record<string, boolean> }) {
      return world.projects
        .filter((p) => where.status === undefined || p.status === where.status)
        .map((p) => pick(p, select));
    },
  };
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
  // The service locks the project row first: a key that matches no project locks nothing (NOT_FOUND).
  const lockProject = async (key: string) => {
    const row = world.projects.find((p) => p.key === key);
    return row === undefined ? null : { project: { ...row }, channels: [] };
  };
  const authTransaction = auth.$transaction.bind(auth);
  return Object.assign(auth, {
    project,
    draft,
    $transaction: (fn: (tx: object) => Promise<unknown>, options?: { maxWait?: number; timeout?: number }) =>
      authTransaction((tx) =>
        fn(Object.assign(tx, { project, draft, lockProject, lockDraft: (key: { kind: string; scope: string; key: string }) => draft.findUnique({ where: { kind_scope_key: key } }) })),
        options),
  }) as unknown as StudioDb;
}

async function withRoute(
  options: WorldOptions,
  run: (session: (name: Actor) => Promise<SeededSession | null>) => Promise<void>,
) {
  world = freshWorld(options);
  // The route reads the real clock, so sessions are seeded live.
  const auth = createAuthTestDb(() => new Date());
  const sessions: Record<Actor, SeededSession | null> = {
    anonymous: null,
    unassigned: await seedSession(auth, new Date(), 'member'),
    viewer: await seedSession(auth, new Date(), 'member', { projects: { 'p-alpha': 'viewer' } }),
    editor: await seedSession(auth, new Date(), 'member', { projects: { 'p-alpha': 'editor' } }),
    owner: await seedSession(auth, new Date(), 'owner'),
  };
  setSharedStudioDbForTests(storage(auth), DB_URL);
  try {
    await run(async (name) => sessions[name]);
  } finally {
    setSharedStudioDbForTests(undefined);
  }
}

type PutOptions = { query?: string; omitCsrf?: boolean; origin?: string; rawBody?: string };

/** One request. The counters are reset first, so after a call they describe that call only. */
async function put(session: SeededSession | null, key: string, body: unknown, options: PutOptions = {}): Promise<Response> {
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
  const url = `${HTTP_TEST_ORIGIN}/api/studio/drafts/tokens/${key}/default${options.query ?? ''}`;
  const text = options.rawBody ?? JSON.stringify(body);
  world.keyLookups = 0;
  world.reads = 0;
  world.writes = 0;
  const request = asStudioRequest(url, { method: 'PUT', headers, body: text });
  return PUT(request as never, { params: Promise.resolve({ scope: key }) });
}

test('an editor saves the project override: 200, no-store, one write under the path key, the orphan dropped, the shared document untouched', async () => {
  await withRoute({ alpha: 'orphan' }, async (session) => {
    const response = await put(await session('editor'), 'alpha', ACCENT_ONLY);

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { scope: 'alpha', revision: 3, changed: true });
    assert.equal(world.writes, 1);
    // Replaced, not merged: builder-gone is an orphan and the body does not name it, so it is gone.
    assert.deepEqual(storedRow('alpha')?.doc, { schemaVersion: 1, values: { 'builder-accent': { light: '#1d4ed8' } } });
    assert.equal(storedRow('alpha')?.revision, 3);
    assert.equal(storedRow('alpha')?.scope, 'alpha');
    // The shared row is the same as before the call.
    assert.deepEqual(storedRow('shared'), {
      id: 'd-shared',
      kind: 'tokens',
      scope: 'shared',
      key: 'default',
      revision: 3,
      checksum: 'seed',
      doc: SHARED_DOC,
    });
  });
});

test('an owner saves an override for a project with no row: the row is created at revision 1', async () => {
  await withRoute({ alpha: 'none' }, async (session) => {
    const body = { expectedRevision: 0, tokens: [{ name: 'builder-accent', light: '#1d4ed8' }] };
    const response = await put(await session('owner'), 'alpha', body);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { scope: 'alpha', revision: 1, changed: true });
    assert.equal(world.writes, 1);
    assert.equal(storedRow('alpha')?.revision, 1);
  });
});

test('an unchanged override answers changed false, keeps the revision and writes nothing', async () => {
  await withRoute({ alpha: 'clean' }, async (session) => {
    const response = await put(await session('editor'), 'alpha', CLEAN_ALPHA);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { scope: 'alpha', revision: 2, changed: false });
    assert.equal(world.writes, 0);
    assert.equal(storedRow('alpha')?.revision, 2);
  });
});

test('a stale revision is 409 stale and writes nothing, including when the content is unchanged', async () => {
  await withRoute({ alpha: 'clean' }, async (session) => {
    const owner = await session('owner');
    const changed = await put(owner, 'alpha', { ...ACCENT_ONLY, expectedRevision: 1 });
    assert.equal(changed.status, 409);
    assert.deepEqual(await changed.json(), { error: { code: 'CONFLICT', reason: 'stale' } });
    assert.equal(world.writes, 0);

    const unchanged = await put(owner, 'alpha', { ...CLEAN_ALPHA, expectedRevision: 1 });
    assert.equal(unchanged.status, 409, 'the revision is checked before the no-change return');
    assert.deepEqual(await unchanged.json(), { error: { code: 'CONFLICT', reason: 'stale' } });
    assert.equal(world.writes, 0);
    assert.equal(storedRow('alpha')?.revision, 2);
  });
});

test('the path key must be a project key: ALPHA and the reserved shared are 422 for every signed-in actor, before any key lookup or read', async () => {
  await withRoute({}, async (session) => {
    for (const actor of ['unassigned', 'viewer', 'editor', 'owner'] as const) {
      const response = await put(await session(actor), 'ALPHA', ACCENT_ONLY);
      assert.equal(response.status, 422, actor);
      assert.equal(world.keyLookups, 0, 'the key is refused before the project is looked up');
      assert.equal(world.reads, 0);
      assert.equal(world.writes, 0);
    }
    // shared never reaches this file through routing (the static segment wins), and this route refuses it anyway.
    const reserved = await put(await session('owner'), 'shared', ACCENT_ONLY);
    assert.equal(reserved.status, 422);
    assert.equal(world.writes, 0);
  });
});

test('a body the parser refuses is 422 for every actor and every key, the same answer whether or not the project exists', async () => {
  const refused: unknown[] = [
    { ...ACCENT_ONLY, scope: 'beta' },
    { expectedRevision: 2, tokens: [{ name: 'builder-gone', light: '#000000' }] },
    { expectedRevision: 2, tokens: [{ name: 'constructor', light: '#000000' }] },
    {
      expectedRevision: 2,
      tokens: [
        { name: 'builder-text', light: '#101010' },
        { name: 'builder-text', light: '#202020' },
      ],
    },
    { expectedRevision: 2, tokens: [{ name: 'builder-text', light: 'oklch(. . .)' }] },
    { expectedRevision: 2, tokens: [{ name: 'builder-text', light: '#101010', note: 'x' }] },
    { expectedRevision: -1, tokens: [] },
  ];
  await withRoute({}, async (session) => {
    for (const body of refused) {
      const texts: string[] = [];
      // alpha is assigned to the editor, beta is not, gamma is no project: all three must answer alike.
      for (const key of ['alpha', 'beta', 'gamma']) {
        for (const actor of ['unassigned', 'viewer', 'editor', 'owner'] as const) {
          const response = await put(await session(actor), key, body);
          assert.equal(response.status, 422, `${JSON.stringify(body)} to ${key} as ${actor}`);
          assert.equal(response.headers.get('cache-control'), 'no-store');
          texts.push(await response.text());
          assert.equal(world.keyLookups, 0, 'the body is refused before the project is looked up');
          assert.equal(world.reads, 0);
          assert.equal(world.writes, 0);
        }
      }
      assert.equal(new Set(texts).size, 1, `one answer for every key and actor: ${JSON.stringify(body)}`);
    }
  });
});

test('an unknown key and an unassigned key give the same 404 body and headers for a member, and nothing is written', async () => {
  await withRoute({}, async (session) => {
    const editor = await session('editor');
    const unassigned = await session('unassigned');
    const editorUnknown = await put(editor, 'gamma', ACCENT_ONLY);
    const editorOther = await put(editor, 'beta', ACCENT_ONLY);
    const unassignedUnknown = await put(unassigned, 'gamma', ACCENT_ONLY);
    const unassignedAlpha = await put(unassigned, 'alpha', ACCENT_ONLY);

    for (const response of [editorUnknown, editorOther, unassignedUnknown, unassignedAlpha]) {
      assert.equal(response.status, 404);
      assert.equal(world.writes, 0);
    }
    const reference = await editorUnknown.text();
    assert.equal(await editorOther.text(), reference, 'an editor cannot tell an unassigned project from an unknown key');
    assert.equal(await unassignedUnknown.text(), reference);
    assert.equal(await unassignedAlpha.text(), reference);
    const headers = [editorUnknown, editorOther, unassignedUnknown, unassignedAlpha].map((r) =>
      JSON.stringify([...r.headers.entries()].sort()),
    );
    assert.equal(new Set(headers).size, 1, 'the same headers for every case');
  });
});

test('an owner gets 404 for an unknown key with the same body a member gets, and creates nothing', async () => {
  await withRoute({}, async (session) => {
    const owner = await put(await session('owner'), 'gamma', ACCENT_ONLY);
    const member = await put(await session('editor'), 'gamma', ACCENT_ONLY);

    assert.equal(owner.status, 404);
    assert.equal(await owner.text(), await member.text());
    assert.equal(world.writes, 0);
    assert.equal(world.drafts.some((d) => d.scope === 'gamma'), false);
  });
});

test('a viewer of the project is 403 for a valid body, and no token row is read or written', async () => {
  await withRoute({ alpha: 'clean' }, async (session) => {
    const response = await put(await session('viewer'), 'alpha', CLEAN_ALPHA);

    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: { code: 'FORBIDDEN' } });
    assert.equal(world.reads, 0);
    assert.equal(world.writes, 0);
  });
});

test('an archived project is 409 project_archived for an editor and an owner, writes nothing and stays archived', async () => {
  await withRoute({ alpha: 'clean', archived: true }, async (session) => {
    for (const actor of ['editor', 'owner'] as const) {
      const response = await put(await session(actor), 'alpha', ACCENT_ONLY);
      assert.equal(response.status, 409, actor);
      assert.deepEqual(await response.json(), { error: { code: 'CONFLICT', reason: 'project_archived' } });
      assert.equal(world.writes, 0);
    }
    assert.equal(world.projects.find((p) => p.key === 'alpha')?.status, 'archived');
    assert.equal(storedRow('alpha')?.revision, 2);
  });
});

test('the query must be empty: a scope in the query is 422 and writes nothing', async () => {
  await withRoute({}, async (session) => {
    const response = await put(await session('owner'), 'alpha', ACCENT_ONLY, { query: '?scope=beta' });

    assert.equal(response.status, 422);
    assert.equal(world.writes, 0);
  });
});

test('a missing CSRF token is 403 CSRF_INVALID and writes nothing', async () => {
  await withRoute({}, async (session) => {
    const response = await put(await session('editor'), 'alpha', ACCENT_ONLY, { omitCsrf: true });

    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: { code: 'CSRF_INVALID' } });
    assert.equal(world.writes, 0);
  });
});

test('a cross-origin write is 403 and writes nothing', async () => {
  await withRoute({}, async (session) => {
    const response = await put(await session('editor'), 'alpha', ACCENT_ONLY, { origin: 'http://attacker.test' });

    assert.equal(response.status, 403);
    assert.equal(world.writes, 0);
  });
});

test('a body over 64 KiB is 413 and writes nothing', async () => {
  await withRoute({}, async (session) => {
    const response = await put(await session('editor'), 'alpha', undefined, { rawBody: 'x'.repeat(65 * 1024) });

    assert.equal(response.status, 413);
    assert.equal(world.writes, 0);
  });
});

test('an anonymous write is 401 and writes nothing', async () => {
  await withRoute({}, async (session) => {
    const response = await put(await session('anonymous'), 'alpha', ACCENT_ONLY);

    assert.equal(response.status, 401);
    assert.equal(world.writes, 0);
  });
});

test('the declared action is draft.edit, read from the route source', () => {
  // Behaviour cannot tell draft.edit from draft.edit.shared on the shared route, and the saveTokens service
  // checks again, so a swapped action would pass the matrix. This pins the literal in the route file.
  const source = readFileSync(ROUTE_SOURCE, 'utf8');
  assert.deepEqual(source.match(/action: '[^']*'/g), ["action: 'draft.edit'"]);
});
