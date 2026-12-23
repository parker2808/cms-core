import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { CSRF_HEADER } from '../src/server/http/csrf-verify.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  type SeededSession,
  seedSession,
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-06T15:00:00.000Z');
const postInput = studioRouteInputSchema(
  z.object({ ping: z.string().min(1) }).strict(),
  z.object({ projectId: z.string().min(1) }).strict(),
);

test('P2-R63: can() resource uses query projectId only, not body projectId', async () => {
  const db = createAuthTestDb(() => BASE);
  const viewer = await seedSession(db, BASE, 'member', { projects: { 'p-seen': 'viewer' } });
  let handlerRuns = 0;
  const route = defineRoute(
    {
      action: 'project.read',
      methods: ['POST'],
      input: postInput,
      resolveResource: ({ query }) => {
        const projectId = query.projectId;
        if (typeof projectId !== 'string' || projectId.length === 0) {
          throw new Error('missing projectId');
        }
        return { projectId, scope: 'project' as const };
      },
      handler: async () => {
        handlerRuns += 1;
        return { ok: true };
      },
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const hidden = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/p?projectId=p-hidden`, {
      method: 'POST',
      headers: actionHeaders(viewer.plain, viewer.csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(hidden.status, 404);

  const smuggled = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/p?projectId=p-hidden`, {
      method: 'POST',
      headers: actionHeaders(viewer.plain, viewer.csrf),
      body: JSON.stringify({ ping: 'x', projectId: 'p-seen' }),
    }),
  );
  assert.equal(smuggled.status, 422);
  assert.equal(handlerRuns, 0, 'handler must not run for a body projectId');

  const accepted = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/p?projectId=p-seen`, {
      method: 'POST',
      headers: actionHeaders(viewer.plain, viewer.csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(accepted.status, 200);
  assert.equal(handlerRuns, 1, 'control: handler runs once for a query-only request');

  const optionalBodyProjectInput = studioRouteInputSchema(
    z.object({ ping: z.string().min(1), projectId: z.string().min(1).optional() }).strict(),
    z.object({ projectId: z.string().min(1) }).strict(),
  );
  assert.throws(
    () =>
      defineRoute(
        {
          action: 'project.read',
          methods: ['POST'],
          input: optionalBodyProjectInput,
          resolveResource: () => ({}),
          handler: async () => ({ ok: true }),
        },
        { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
      ),
    /must not declare "projectId"/,
  );
});

// ---- S3 P12: project routes -------------------------------------------------
// The auth fixture has no project model, so the project delegates are overlaid on it here.
// Route modules read env at import, so env is set before the first dynamic import.

const PROJECT_DB_URL = 'mysql://studio-project-routes-test';

type AuthDb = ReturnType<typeof createAuthTestDb>;
type Json = Record<string, unknown>;
type Role = 'anonymous' | 'unassigned' | 'viewer' | 'editor' | 'owner';

type ProjectRow = {
  id: string;
  key: string;
  name: string;
  note: string | null;
  packageVersion: string | null;
  imageHosts: string[];
  status: 'active' | 'archived';
  archivedAt: Date | null;
};

function pick(row: object, select?: Record<string, boolean>): Json {
  const source = row as Json;
  if (select === undefined) return { ...source };
  return Object.fromEntries(
    Object.entries(select)
      .filter(([, on]) => on)
      .map(([field]) => [field, source[field]]),
  );
}

function projectTables(auth: AuthDb): StudioDb {
  const projects: ProjectRow[] = [
    { id: 'p-alpha', key: 'alpha', name: 'Alpha', note: null, packageVersion: null, imageHosts: [], status: 'active', archivedAt: null },
    { id: 'p-beta', key: 'beta', name: 'Beta', note: null, packageVersion: null, imageHosts: [], status: 'active', archivedAt: null },
  ];
  const channels: Json[] = [
    { id: 'c-alpha-prod', projectId: 'p-alpha', name: 'production', policy: 'latest', releaseId: null, revision: 1 },
  ];
  let seq = 0;
  const project = {
    async findUnique({ where, select }: { where: { key?: string; id?: string }; select?: Record<string, boolean> }) {
      const row = projects.find((p) => (where.key !== undefined ? p.key === where.key : p.id === where.id));
      return row ? pick(row, select) : null;
    },
    async findMany({
      where,
      take,
      select,
    }: {
      where: { key?: { gt: string }; status?: string; id?: { in: string[] } };
      take?: number;
      select?: Record<string, boolean>;
    }) {
      const rows = projects
        .filter((p) => where.key === undefined || p.key > where.key.gt)
        .filter((p) => where.status === undefined || p.status === where.status)
        .filter((p) => where.id === undefined || where.id.in.includes(p.id))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      return (take === undefined ? rows : rows.slice(0, take)).map((p) => pick(p, select));
    },
    async create({ data, select }: { data: Json; select?: Record<string, boolean> }) {
      seq += 1;
      const row = { id: `p-new-${seq}`, status: 'active', archivedAt: null, ...data } as unknown as ProjectRow;
      projects.push(row);
      return pick(row, select);
    },
    async update({ where, data, select }: { where: { id: string }; data: Json; select?: Record<string, boolean> }) {
      const row = projects.find((p) => p.id === where.id)!;
      Object.assign(row, data);
      return pick(row, select);
    },
  };
  const channel = {
    async create({ data }: { data: Json }) {
      seq += 1;
      channels.push({ id: `c-${seq}`, ...data });
      return { id: `c-${seq}` };
    },
    async findMany() {
      return [];
    },
  };
  const lockProject = async (key: string) => {
    const row = projects.find((p) => p.key === key);
    if (row === undefined) return null;
    return {
      project: { ...row },
      channels: channels.filter((c) => c.projectId === row.id).map((c) => ({ ...c })),
    };
  };
  const authTransaction = auth.$transaction.bind(auth);
  return Object.assign(auth, {
    project,
    channel,
    $transaction: (
      fn: (tx: object) => Promise<unknown>,
      options?: { maxWait?: number; timeout?: number },
    ) =>
      authTransaction((tx) => fn(Object.assign(tx, { project, channel, lockProject })), options),
  }) as unknown as StudioDb;
}

async function withProjectRoutes(
  run: (ctx: { auth: AuthDb; list: typeof import('../app/api/studio/projects/route.ts'); one: typeof import('../app/api/studio/projects/[key]/route.ts') }) => Promise<void>,
) {
  // The route reads the real clock (defineRoute has no `now` injection), so sessions are seeded live.
  const auth = createAuthTestDb(() => new Date());
  process.env.DATABASE_URL = PROJECT_DB_URL;
  process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;
  const list = await import('../app/api/studio/projects/route.ts');
  const one = await import('../app/api/studio/projects/[key]/route.ts');
  setSharedStudioDbForTests(projectTables(auth), PROJECT_DB_URL);
  try {
    await run({ auth, list, one });
  } finally {
    setSharedStudioDbForTests(undefined);
  }
}

async function sessionFor(auth: AuthDb, role: Role): Promise<SeededSession | null> {
  if (role === 'anonymous') return null;
  if (role === 'owner') return seedSession(auth, new Date(), 'owner');
  if (role === 'unassigned') return seedSession(auth, new Date(), 'member');
  return seedSession(auth, new Date(), 'member', { projects: { 'p-alpha': role } });
}

function req(session: SeededSession | null, method: string, path: string, body?: unknown, csrf = true): Request {
  const url = `${HTTP_TEST_ORIGIN}${path}`;
  const init = { method, body: body === undefined ? undefined : JSON.stringify(body) };
  if (session === null) {
    const headers = new Headers({ host: 'localhost:3000', 'x-forwarded-proto': 'http', origin: HTTP_TEST_ORIGIN, 'content-type': 'application/json' });
    return asStudioRequest(url, { ...init, headers }) as never;
  }
  const headers = actionHeaders(session.plain, session.csrf);
  if (!csrf) headers.delete(CSRF_HEADER);
  return asStudioRequest(url, { ...init, headers }) as never;
}

const keyCtx = (key: string) => ({ params: Promise.resolve({ key }) });

async function bodyOf(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

test('P12-X1: status per role on list, create, read and update', async () => {
  await withProjectRoutes(async ({ auth, list, one }) => {
    const expected: Record<Role, [number, number, number, number]> = {
      //              list GET  POST  GET one  PATCH one
      anonymous:  [401, 401, 401, 401],
      unassigned: [404, 403, 404, 404],
      viewer:     [200, 403, 200, 403],
      editor:     [200, 403, 200, 403],
      owner:      [200, 200, 200, 200],
    };
    for (const role of Object.keys(expected) as Role[]) {
      const s = await sessionFor(auth, role);
      const [listStatus, postStatus, oneStatus, patchStatus] = expected[role];
      assert.equal((await list.GET!(req(s, 'GET', '/api/studio/projects') as never)).status, listStatus, `${role} list GET`);
      assert.equal(
        (await list.POST!(req(s, 'POST', '/api/studio/projects', { key: role === 'owner' ? 'gamma' : 'delta', name: 'G' }) as never)).status,
        postStatus,
        `${role} POST`,
      );
      assert.equal((await one.GET!(req(s, 'GET', '/api/studio/projects/alpha') as never, keyCtx('alpha'))).status, oneStatus, `${role} GET one`);
      assert.equal(
        (await one.PATCH!(req(s, 'PATCH', '/api/studio/projects/alpha', { name: 'Alpha two' }) as never, keyCtx('alpha'))).status,
        patchStatus,
        `${role} PATCH one`,
      );
    }
  });
});

test('P12-X1b: list shows only assigned projects to a viewer, all to the owner', async () => {
  await withProjectRoutes(async ({ auth, list }) => {
    const viewer = await sessionFor(auth, 'viewer');
    const owner = await sessionFor(auth, 'owner');
    const viewerKeys = (await bodyOf(await list.GET!(req(viewer, 'GET', '/api/studio/projects') as never))).projects as Json[];
    assert.deepEqual(viewerKeys.map((p) => p.key), ['alpha']);
    const viewerList = await list.GET!(req(viewer, 'GET', '/api/studio/projects') as never);
    assert.equal(viewerList.headers.get('cache-control'), 'no-store', 'success response is no-store');
    const hiddenList = await list.GET!(req(await sessionFor(auth, 'unassigned'), 'GET', '/api/studio/projects') as never);
    assert.equal(hiddenList.status, 404);
    assert.equal(hiddenList.headers.get('cache-control'), 'no-store', 'error response is no-store');
    const ownerKeys = (await bodyOf(await list.GET!(req(owner, 'GET', '/api/studio/projects') as never))).projects as Json[];
    assert.deepEqual(ownerKeys.map((p) => p.key), ['alpha', 'beta']);
  });
});

test('P12-X2: forbidden body fields, reserved keys and bad query values are 422 before any write', async () => {
  await withProjectRoutes(async ({ auth, list, one }) => {
    const owner = await sessionFor(auth, 'owner');
    const bad: Array<[string, Response | Promise<Response>]> = [
      ['PATCH key', one.PATCH!(req(owner, 'PATCH', '/api/studio/projects/alpha', { key: 'alpha-2' }) as never, keyCtx('alpha'))],
      ['PATCH status', one.PATCH!(req(owner, 'PATCH', '/api/studio/projects/alpha', { status: 'archived' }) as never, keyCtx('alpha'))],
      ['PATCH empty', one.PATCH!(req(owner, 'PATCH', '/api/studio/projects/alpha', {}) as never, keyCtx('alpha'))],
      ['POST status', list.POST!(req(owner, 'POST', '/api/studio/projects', { key: 'gamma', name: 'G', status: 'archived' }) as never)],
      ['POST projectId', list.POST!(req(owner, 'POST', '/api/studio/projects', { key: 'gamma', name: 'G', projectId: 'p-alpha' }) as never)],
      ['POST reserved key', list.POST!(req(owner, 'POST', '/api/studio/projects', { key: 'shared', name: 'G' }) as never)],
      ['GET cursor uppercase', list.GET!(req(owner, 'GET', '/api/studio/projects?cursor=ALPHA') as never)],
      ['GET status unknown', list.GET!(req(owner, 'GET', '/api/studio/projects?status=deleted') as never)],
      ['GET scope query', list.GET!(req(owner, 'GET', '/api/studio/projects?scope=shared') as never)],
      ['GET one uppercase key', one.GET!(req(owner, 'GET', '/api/studio/projects/ALPHA') as never, keyCtx('ALPHA'))],
      ['GET one short key', one.GET!(req(owner, 'GET', '/api/studio/projects/ab') as never, keyCtx('ab'))],
    ];
    for (const [label, pending] of bad) {
      const response = await pending;
      assert.equal(response.status, 422, label);
      assert.equal((await bodyOf(response)).error !== undefined, true, `${label} error body`);
    }
    const created = await list.GET!(req(owner, 'GET', '/api/studio/projects') as never);
    assert.deepEqual(((await bodyOf(created)).projects as Json[]).map((p) => p.key), ['alpha', 'beta'], 'nothing written');
  });
});

test('P12-X3: a write without the CSRF header is 403 and writes nothing', async () => {
  await withProjectRoutes(async ({ auth, list, one }) => {
    const owner = await sessionFor(auth, 'owner');
    const post = await list.POST!(req(owner, 'POST', '/api/studio/projects', { key: 'gamma', name: 'G' }, false) as never);
    assert.equal(post.status, 403);
    assert.equal(((await bodyOf(post)).error as { code: string }).code, 'CSRF_INVALID');
    const afterRejectedPost = await list.GET!(req(owner, 'GET', '/api/studio/projects') as never);
    assert.deepEqual(((await bodyOf(afterRejectedPost)).projects as Json[]).map((p) => p.key), ['alpha', 'beta'], 'rejected POST created nothing');
    const patch = await one.PATCH!(req(owner, 'PATCH', '/api/studio/projects/alpha', { name: 'X' }, false) as never, keyCtx('alpha'));
    assert.equal(patch.status, 403);
    const read = await one.GET!(req(owner, 'GET', '/api/studio/projects/alpha') as never, keyCtx('alpha'));
    assert.equal(((await bodyOf(read)).name as string), 'Alpha', 'PATCH without CSRF changed nothing');
  });
});

test('P12-X4: an unassigned member gets the same 404 for an unknown key and an unassigned one', async () => {
  await withProjectRoutes(async ({ auth, one }) => {
    const unassigned = await sessionFor(auth, 'unassigned');
    const viewer = await sessionFor(auth, 'viewer');
    const unknown = await one.GET!(req(unassigned, 'GET', '/api/studio/projects/missing') as never, keyCtx('missing'));
    const hidden = await one.GET!(req(unassigned, 'GET', '/api/studio/projects/beta') as never, keyCtx('beta'));
    assert.equal(unknown.status, 404);
    assert.equal(hidden.status, 404);
    assert.equal(await unknown.text(), await hidden.text(), 'GET: unknown and unassigned bodies match');

    const unknownPatch = await one.PATCH!(req(viewer, 'PATCH', '/api/studio/projects/missing', { name: 'X' }) as never, keyCtx('missing'));
    const hiddenPatch = await one.PATCH!(req(viewer, 'PATCH', '/api/studio/projects/beta', { name: 'X' }) as never, keyCtx('beta'));
    assert.equal(unknownPatch.status, 404);
    assert.equal(hiddenPatch.status, 404);
    assert.equal(await unknownPatch.text(), await hiddenPatch.text(), 'PATCH: unknown and unassigned bodies match');
  });
});

test('P12-X5: a created project is readable and an owner update is visible', async () => {
  await withProjectRoutes(async ({ auth, list, one }) => {
    const owner = await sessionFor(auth, 'owner');
    const created = await list.POST!(req(owner, 'POST', '/api/studio/projects', { key: 'gamma', name: 'G' }) as never);
    assert.equal(created.status, 200);
    assert.deepEqual(await bodyOf(created), { key: 'gamma' });
    const read = await one.GET!(req(owner, 'GET', '/api/studio/projects/gamma') as never, keyCtx('gamma'));
    assert.equal(((await bodyOf(read)).name as string), 'G');
    const patched = await one.PATCH!(req(owner, 'PATCH', '/api/studio/projects/alpha', { name: 'Alpha two' }) as never, keyCtx('alpha'));
    assert.equal(patched.status, 200);
    const again = await one.GET!(req(owner, 'GET', '/api/studio/projects/alpha') as never, keyCtx('alpha'));
    assert.equal(((await bodyOf(again)).name as string), 'Alpha two');
  });
});