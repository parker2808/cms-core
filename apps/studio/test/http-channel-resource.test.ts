import assert from 'node:assert/strict';
import { test } from 'node:test';

import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { CSRF_HEADER } from '../src/server/http/csrf-verify.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  type SeededSession,
  seedSession,
} from './http-test-helpers.ts';

// ---- S3 P14: channel routes -------------------------------------------------
// Same harness as the P12/P13 project rows: the auth fixture plus overlaid project and channel
// delegates. The real services and the real releasePort run; only the storage is fake. The fake store
// has no Release rows: the head is empty (no newest release) and every release id is unknown.

const CHANNEL_DB_URL = 'mysql://studio-channel-routes-test';

type AuthDb = ReturnType<typeof createAuthTestDb>;
type Json = Record<string, unknown>;
type Role = 'anonymous' | 'unassigned' | 'viewer' | 'editor' | 'owner';

type ProjectRow = { id: string; key: string; name: string; status: 'active' | 'archived' };
type ChannelRow = {
  id: string;
  projectId: string;
  name: string;
  policy: 'latest' | 'pinned';
  releaseId: string | null;
  revision: number;
};

function pick(row: Json, select?: Record<string, boolean>): Json {
  if (select === undefined) return { ...row };
  return Object.fromEntries(
    Object.entries(select)
      .filter(([, on]) => on)
      .map(([field]) => [field, row[field]]),
  );
}

/** Fresh in-memory state per test: alpha (production, staging) and beta (production, unassigned to the viewer). */
function channelTables(auth: AuthDb, state: { projects: ProjectRow[]; channels: ChannelRow[]; moves: Json[] }): StudioDb {
  let seq = 0;
  const project = {
    async findUnique({ where, select }: { where: { key?: string; id?: string }; select?: Record<string, boolean> }) {
      const row = state.projects.find((p) => (where.key !== undefined ? p.key === where.key : p.id === where.id));
      return row ? pick({ ...row }, select) : null;
    },
  };
  const channel = {
    async findMany({ where, select }: { where: { projectId: string }; select?: Record<string, boolean> }) {
      return state.channels.filter((c) => c.projectId === where.projectId).map((c) => pick({ ...c }, select));
    },
    async create({ data }: { data: Json }) {
      seq += 1;
      const row = { id: `c-new-${seq}`, releaseId: null, ...data } as unknown as ChannelRow;
      state.channels.push(row);
      return { id: row.id };
    },
    async updateMany({ where, data }: { where: { id: string; projectId?: string; revision?: number }; data: Json }) {
      const hit = state.channels.filter(
        (c) =>
          c.id === where.id &&
          (where.projectId === undefined || c.projectId === where.projectId) &&
          (where.revision === undefined || c.revision === where.revision),
      );
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    },
    async deleteMany({ where }: { where: { id: string; projectId: string } }) {
      const before = state.channels.length;
      state.channels = state.channels.filter((c) => !(c.id === where.id && c.projectId === where.projectId));
      return { count: before - state.channels.length };
    },
  };
  const channelMove = {
    async findMany({ where, select }: { where: { projectKey: string }; select?: Record<string, boolean> }) {
      return state.moves.filter((m) => m.projectKey === where.projectKey).map((m) => pick(m, select));
    },
    async create({ data }: { data: Json }) {
      state.moves.push({ ...data, at: new Date() });
      return { id: `m-${state.moves.length}` };
    },
  };
  const lockProject = async (key: string) => {
    const row = state.projects.find((p) => p.key === key);
    if (row === undefined) return null;
    return {
      project: { ...row },
      channels: state.channels.filter((c) => c.projectId === row.id).map((c) => ({ ...c })),
    };
  };
  // The fake store has no release rows: an empty head (no newest release) and no release id that exists (S5 P6).
  const lockReleaseHead = async () => ({ releaseId: null, seq: 0 });
  const lockReleaseById = async () => null;
  // S6 P7: the revision seed counts the stored history of the name; no Outbox rows are read by these routes.
  const countChannelHistoryForUpdate = async (projectKey: string, channelName: string) =>
    state.moves.filter((m) => m.projectKey === projectKey && m.channelName === channelName).length;
  const enqueueOutbox = async () => 0;
  const authTransaction = auth.$transaction.bind(auth);
  return Object.assign(auth, {
    project,
    channel,
    channelMove,
    $transaction: (fn: (tx: object) => Promise<unknown>, options?: { maxWait?: number; timeout?: number }) =>
      authTransaction((tx) =>
        fn(Object.assign(tx, { project, channel, channelMove, lockProject, lockReleaseHead, lockReleaseById, countChannelHistoryForUpdate, enqueueOutbox })),
      options),
  }) as unknown as StudioDb;
}

function freshState() {
  return {
    projects: [
      { id: 'p-alpha', key: 'alpha', name: 'Alpha', status: 'active' as const },
      { id: 'p-beta', key: 'beta', name: 'Beta', status: 'active' as const },
    ],
    channels: [
      { id: 'c-alpha-prod', projectId: 'p-alpha', name: 'production', policy: 'latest' as const, releaseId: null, revision: 1 },
      { id: 'c-alpha-stg', projectId: 'p-alpha', name: 'staging', policy: 'pinned' as const, releaseId: null, revision: 1 },
      { id: 'c-beta-prod', projectId: 'p-beta', name: 'production', policy: 'latest' as const, releaseId: null, revision: 1 },
    ],
    moves: [] as Json[],
  };
}

async function withChannelRoutes(
  run: (ctx: {
    auth: AuthDb;
    state: ReturnType<typeof freshState>;
    list: typeof import('../app/api/studio/projects/[key]/channels/route.ts');
    one: typeof import('../app/api/studio/projects/[key]/channels/[name]/route.ts');
    move: typeof import('../app/api/studio/projects/[key]/channels/[name]/move/route.ts');
  }) => Promise<void>,
) {
  // The route reads the real clock (defineRoute has no `now` injection), so sessions are seeded live.
  const auth = createAuthTestDb(() => new Date());
  process.env.DATABASE_URL = CHANNEL_DB_URL;
  process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;
  const list = await import('../app/api/studio/projects/[key]/channels/route.ts');
  const one = await import('../app/api/studio/projects/[key]/channels/[name]/route.ts');
  const move = await import('../app/api/studio/projects/[key]/channels/[name]/move/route.ts');
  const state = freshState();
  setSharedStudioDbForTests(channelTables(auth, state), CHANNEL_DB_URL);
  try {
    await run({ auth, state, list, one, move });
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
const channelCtx = (key: string, name: string) => ({ params: Promise.resolve({ key, name }) });

async function bodyOf(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

const LIST = '/api/studio/projects/alpha/channels';
const ONE = '/api/studio/projects/alpha/channels/staging';

test('P14-X1: status per role on list, create, policy change and delete', async () => {
  const expected: Record<Role, [number, number, number, number]> = {
    //              list GET  POST  PATCH  DELETE
    anonymous:  [401, 401, 401, 401],
    unassigned: [404, 404, 404, 404],
    viewer:     [200, 403, 403, 403],
    editor:     [200, 403, 403, 403],
    owner:      [200, 200, 200, 200],
  };
  for (const role of Object.keys(expected) as Role[]) {
    await withChannelRoutes(async ({ auth, list, one }) => {
      const s = await sessionFor(auth, role);
      const [listStatus, postStatus, patchStatus, deleteStatus] = expected[role];
      assert.equal((await list.GET!(req(s, 'GET', LIST) as never, keyCtx('alpha'))).status, listStatus, `${role} list GET`);
      assert.equal(
        (await list.POST!(req(s, 'POST', LIST, { name: 'qa', policy: 'latest' }) as never, keyCtx('alpha'))).status,
        postStatus,
        `${role} POST`,
      );
      assert.equal(
        (await one.PATCH!(req(s, 'PATCH', ONE, { policy: 'latest', expectedRevision: 1 }) as never, channelCtx('alpha', 'staging'))).status,
        patchStatus,
        `${role} PATCH`,
      );
      assert.equal(
        (await one.DELETE!(req(s, 'DELETE', ONE, { confirmName: 'staging' }) as never, channelCtx('alpha', 'staging'))).status,
        deleteStatus,
        `${role} DELETE`,
      );
    });
  }
});

test('P14-X2: unknown body, query and value fields are 422 and write nothing', async () => {
  await withChannelRoutes(async ({ auth, list, one }) => {
    const owner = await sessionFor(auth, 'owner');
    const bad: Array<[string, Promise<Response>]> = [
      ['POST status field', list.POST!(req(owner, 'POST', LIST, { name: 'qa', policy: 'latest', status: 'archived' }) as never, keyCtx('alpha'))],
      ['POST key field', list.POST!(req(owner, 'POST', LIST, { name: 'qa', policy: 'latest', key: 'beta' }) as never, keyCtx('alpha'))],
      ['POST projectId field', list.POST!(req(owner, 'POST', LIST, { name: 'qa', policy: 'latest', projectId: 'p-beta' }) as never, keyCtx('alpha'))],
      ['POST uppercase name', list.POST!(req(owner, 'POST', LIST, { name: 'QA', policy: 'latest' }) as never, keyCtx('alpha'))],
      ['POST unknown policy', list.POST!(req(owner, 'POST', LIST, { name: 'qa', policy: 'sometimes' }) as never, keyCtx('alpha'))],
      ['POST missing policy', list.POST!(req(owner, 'POST', LIST, { name: 'qa' }) as never, keyCtx('alpha'))],
      ['GET query field', list.GET!(req(owner, 'GET', `${LIST}?policy=latest`) as never, keyCtx('alpha'))],
      ['PATCH key field', one.PATCH!(req(owner, 'PATCH', ONE, { policy: 'pinned', expectedRevision: 1, key: 'beta' }) as never, channelCtx('alpha', 'staging'))],
      ['PATCH status field', one.PATCH!(req(owner, 'PATCH', ONE, { policy: 'pinned', expectedRevision: 1, status: 'archived' }) as never, channelCtx('alpha', 'staging'))],
      ['PATCH missing revision', one.PATCH!(req(owner, 'PATCH', ONE, { policy: 'pinned' }) as never, channelCtx('alpha', 'staging'))],
      ['PATCH zero revision', one.PATCH!(req(owner, 'PATCH', ONE, { policy: 'pinned', expectedRevision: 0 }) as never, channelCtx('alpha', 'staging'))],
      ['PATCH string revision', one.PATCH!(req(owner, 'PATCH', ONE, { policy: 'pinned', expectedRevision: '1' }) as never, channelCtx('alpha', 'staging'))],
      ['DELETE extra field', one.DELETE!(req(owner, 'DELETE', ONE, { confirmName: 'staging', key: 'beta' }) as never, channelCtx('alpha', 'staging'))],
      ['DELETE empty body', one.DELETE!(req(owner, 'DELETE', ONE, {}) as never, channelCtx('alpha', 'staging'))],
    ];
    for (const [label, pending] of bad) {
      const response = await pending;
      assert.equal(response.status, 422, label);
      assert.deepEqual(await bodyOf(response), { error: { code: 'VALIDATION_ERROR' } }, `${label} error body`);
    }
    const listed = await bodyOf(await list.GET!(req(owner, 'GET', LIST) as never, keyCtx('alpha')));
    assert.deepEqual((listed.channels as Json[]).map((c) => c.name), ['production', 'staging'], 'nothing written');
    const staging = (listed.channels as Json[]).find((c) => c.name === 'staging');
    assert.equal(staging?.policy, 'pinned', 'PATCH rejected: policy unchanged');
    assert.equal(staging?.revision, 1, 'PATCH rejected: revision unchanged');
  });
});

test('P14-X3: a write without the CSRF header is 403 and changes nothing', async () => {
  await withChannelRoutes(async ({ auth, list, one }) => {
    const owner = await sessionFor(auth, 'owner');
    const post = await list.POST!(req(owner, 'POST', LIST, { name: 'qa', policy: 'latest' }, false) as never, keyCtx('alpha'));
    assert.equal(post.status, 403);
    assert.deepEqual(await bodyOf(post), { error: { code: 'CSRF_INVALID' } });
    const patch = await one.PATCH!(req(owner, 'PATCH', ONE, { policy: 'latest', expectedRevision: 1 }, false) as never, channelCtx('alpha', 'staging'));
    assert.equal(patch.status, 403);
    const del = await one.DELETE!(req(owner, 'DELETE', ONE, { confirmName: 'staging' }, false) as never, channelCtx('alpha', 'staging'));
    assert.equal(del.status, 403);
    const listed = await bodyOf(await list.GET!(req(owner, 'GET', LIST) as never, keyCtx('alpha')));
    assert.deepEqual((listed.channels as Json[]).map((c) => [c.name, c.policy, c.revision]), [
      ['production', 'latest', 1],
      ['staging', 'pinned', 1],
    ], 'rejected writes changed nothing');
  });
});

test('P14-X4: unassigned and unknown keys get identical 404 bodies on every method', async () => {
  await withChannelRoutes(async ({ auth, list, one }) => {
    const unassigned = await sessionFor(auth, 'unassigned');
    const viewer = await sessionFor(auth, 'viewer');
    const owner = await sessionFor(auth, 'owner');
    // Same method, same body, only the key differs. Unknown ('missing') and unassigned ('beta') must match.
    const pairs: Array<[string, (key: string) => Promise<Response>]> = [
      ['GET list', (key) => list.GET!(req(unassigned, 'GET', `/api/studio/projects/${key}/channels`) as never, keyCtx(key))],
      ['POST create', (key) => list.POST!(req(viewer, 'POST', `/api/studio/projects/${key}/channels`, { name: 'qa', policy: 'latest' }) as never, keyCtx(key))],
      ['PATCH policy', (key) => one.PATCH!(req(viewer, 'PATCH', `/api/studio/projects/${key}/channels/production`, { policy: 'pinned', expectedRevision: 1 }) as never, channelCtx(key, 'production'))],
      ['DELETE channel', (key) => one.DELETE!(req(viewer, 'DELETE', `/api/studio/projects/${key}/channels/production`, { confirmName: 'production' }) as never, channelCtx(key, 'production'))],
    ];
    for (const [label, call] of pairs) {
      const unknown = await call('missing');
      const hidden = await call('beta');
      assert.equal(unknown.status, 404, `${label} unknown`);
      assert.equal(hidden.status, 404, `${label} unassigned`);
      assert.equal(await unknown.text(), await hidden.text(), `${label}: unknown and unassigned bodies match`);
    }
    // The owner gets the same 404 body for an unknown key, from the service rather than the route gate.
    const ownerUnknown = await one.DELETE!(req(owner, 'DELETE', '/api/studio/projects/missing/channels/production', { confirmName: 'production' }) as never, channelCtx('missing', 'production'));
    const hiddenUnknown = await one.DELETE!(req(unassigned, 'DELETE', '/api/studio/projects/missing/channels/production', { confirmName: 'production' }) as never, channelCtx('missing', 'production'));
    assert.equal(ownerUnknown.status, 404);
    assert.equal(await ownerUnknown.text(), await hiddenUnknown.text(), 'owner unknown and unassigned unknown match');
  });
});

test('P14-X5: a bad :key or :name is 422 with the exact error body, before any resolve or write', async () => {
  await withChannelRoutes(async ({ auth, list, one }) => {
    const owner = await sessionFor(auth, 'owner');
    const bad: Array<[string, Promise<Response>]> = [
      ['GET uppercase key', list.GET!(req(owner, 'GET', '/api/studio/projects/ALPHA/channels') as never, keyCtx('ALPHA'))],
      ['GET reserved key', list.GET!(req(owner, 'GET', '/api/studio/projects/shared/channels') as never, keyCtx('shared'))],
      ['POST short key', list.POST!(req(owner, 'POST', '/api/studio/projects/ab/channels', { name: 'qa', policy: 'latest' }) as never, keyCtx('ab'))],
      ['PATCH uppercase name', one.PATCH!(req(owner, 'PATCH', '/api/studio/projects/alpha/channels/Staging', { policy: 'latest', expectedRevision: 1 }) as never, channelCtx('alpha', 'Staging'))],
      ['PATCH leading hyphen name', one.PATCH!(req(owner, 'PATCH', '/api/studio/projects/alpha/channels/-x', { policy: 'latest', expectedRevision: 1 }) as never, channelCtx('alpha', '-x'))],
      ['PATCH long name', one.PATCH!(req(owner, 'PATCH', `/api/studio/projects/alpha/channels/${'a'.repeat(31)}`, { policy: 'latest', expectedRevision: 1 }) as never, channelCtx('alpha', 'a'.repeat(31)))],
      ['DELETE underscore name', one.DELETE!(req(owner, 'DELETE', '/api/studio/projects/alpha/channels/a_b', { confirmName: 'a_b' }) as never, channelCtx('alpha', 'a_b'))],
      ['DELETE uppercase key', one.DELETE!(req(owner, 'DELETE', '/api/studio/projects/ALPHA/channels/staging', { confirmName: 'staging' }) as never, channelCtx('ALPHA', 'staging'))],
    ];
    for (const [label, pending] of bad) {
      const response = await pending;
      assert.equal(response.status, 422, label);
      assert.deepEqual(await bodyOf(response), { error: { code: 'VALIDATION_ERROR' } }, `${label} exact body`);
    }
  });
});

test('P14-X6: production is never deleted (409 channel_protected) and the row stays', async () => {
  await withChannelRoutes(async ({ auth, state, one }) => {
    const owner = await sessionFor(auth, 'owner');
    const response = await one.DELETE!(req(owner, 'DELETE', '/api/studio/projects/alpha/channels/production', { confirmName: 'production' }) as never, channelCtx('alpha', 'production'));
    assert.equal(response.status, 409);
    assert.deepEqual(await bodyOf(response), { error: { code: 'CONFLICT', reason: 'channel_protected' } });
    assert.equal(state.channels.some((c) => c.id === 'c-alpha-prod'), true, 'production row kept');
  });
});

test('P14-X7: service outcomes reach the wire: create, duplicate, stale, policy change with history, confirm mismatch', async () => {
  await withChannelRoutes(async ({ auth, state, list, one }) => {
    const owner = await sessionFor(auth, 'owner');
    const created = await list.POST!(req(owner, 'POST', LIST, { name: 'qa', policy: 'latest' }) as never, keyCtx('alpha'));
    assert.equal(created.status, 200);
    assert.deepEqual(await bodyOf(created), { name: 'qa' });

    const duplicate = await list.POST!(req(owner, 'POST', LIST, { name: 'staging', policy: 'latest' }) as never, keyCtx('alpha'));
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await bodyOf(duplicate), { error: { code: 'CONFLICT', reason: 'name_taken' } });

    const stale = await one.PATCH!(req(owner, 'PATCH', ONE, { policy: 'latest', expectedRevision: 9 }) as never, channelCtx('alpha', 'staging'));
    assert.equal(stale.status, 409);
    assert.deepEqual(await bodyOf(stale), { error: { code: 'CONFLICT', reason: 'stale' } });

    const changed = await one.PATCH!(req(owner, 'PATCH', ONE, { policy: 'latest', expectedRevision: 1 }) as never, channelCtx('alpha', 'staging'));
    assert.equal(changed.status, 200);
    assert.deepEqual(await bodyOf(changed), { name: 'staging', revision: 2, changed: true });
    // S6 P7: the add of qa writes its create row even with no release; the policy change writes one row.
    assert.deepEqual(
      state.moves.map((m) => [m.channelName, m.reason]),
      [
        ['qa', 'create'],
        ['staging', 'policy'],
      ],
    );

    const mismatch = await one.DELETE!(req(owner, 'DELETE', ONE, { confirmName: 'production' }) as never, channelCtx('alpha', 'staging'));
    assert.equal(mismatch.status, 422);
    assert.deepEqual(await bodyOf(mismatch), { error: { code: 'VALIDATION_ERROR', reason: 'confirm_mismatch' } });
    assert.equal(state.channels.some((c) => c.name === 'staging'), true, 'mismatch deleted nothing');

    const deleted = await one.DELETE!(req(owner, 'DELETE', ONE, { confirmName: 'staging' }) as never, channelCtx('alpha', 'staging'));
    assert.equal(deleted.status, 200);
    assert.deepEqual(await bodyOf(deleted), { name: 'staging' });
    assert.equal(state.channels.some((c) => c.name === 'staging'), false, 'delete removed the row');
  });
});

// ---- S3 P15: move route -----------------------------------------------------
// Declares channel.move; moveChannel enforces the reason's own action (owner-only both ways).
// The fake store holds no Release rows, so releasePort finds no release and every move answers 422
// release_not_found. These rows check the gate and that fail-closed answer, not a successful move.

const MOVE_BODY = { toReleaseId: 'rel-1', reason: 'manual', expectedRevision: 1 } as const;
const MOVE_STAGING = '/api/studio/projects/alpha/channels/staging/move';

test('P15-X1: status per role on move; only the owner reaches the service (422 release_not_found)', async () => {
  const expected: Record<Role, number> = {
    anonymous: 401,
    unassigned: 404,
    viewer: 403,
    editor: 403,
    owner: 422,
  };
  for (const role of Object.keys(expected) as Role[]) {
    await withChannelRoutes(async ({ auth, move }) => {
      const s = await sessionFor(auth, role);
      const response = await move.POST!(req(s, 'POST', MOVE_STAGING, MOVE_BODY) as never, channelCtx('alpha', 'staging'));
      assert.equal(response.status, expected[role], `${role} POST move`);
    });
  }
});

test('P15-X2: key, status, scope, projectId, a non-move reason or a bad revision is 422 and moves nothing', async () => {
  await withChannelRoutes(async ({ auth, state, move }) => {
    const owner = await sessionFor(auth, 'owner');
    const bad: Array<[string, Json]> = [
      ['key field', { ...MOVE_BODY, key: 'beta' }],
      ['status field', { ...MOVE_BODY, status: 'archived' }],
      ['scope field', { ...MOVE_BODY, scope: 'shared' }],
      ['projectId field', { ...MOVE_BODY, projectId: 'p-beta' }],
      ['publish reason', { ...MOVE_BODY, reason: 'publish' }],
      ['policy reason', { ...MOVE_BODY, reason: 'policy' }],
      ['create reason', { ...MOVE_BODY, reason: 'create' }],
      ['missing expectedRevision', { toReleaseId: 'rel-1', reason: 'manual' }],
      ['zero revision', { ...MOVE_BODY, expectedRevision: 0 }],
      ['string revision', { ...MOVE_BODY, expectedRevision: '1' }],
      ['missing toReleaseId', { reason: 'manual', expectedRevision: 1 }],
      ['empty toReleaseId', { ...MOVE_BODY, toReleaseId: '' }],
      ['dotted toReleaseId', { ...MOVE_BODY, toReleaseId: 'rel.1' }],
    ];
    for (const [label, body] of bad) {
      const response = await move.POST!(req(owner, 'POST', MOVE_STAGING, body) as never, channelCtx('alpha', 'staging'));
      assert.equal(response.status, 422, label);
      assert.deepEqual(await bodyOf(response), { error: { code: 'VALIDATION_ERROR' } }, `${label} exact body`);
    }
    assert.deepEqual(state.moves, [], 'nothing written');
    assert.equal(state.channels.find((c) => c.name === 'staging')?.revision, 1, 'revision unchanged');
  });
});

test('P15-X3: a move without the CSRF header is 403 and changes nothing', async () => {
  await withChannelRoutes(async ({ auth, state, move }) => {
    const owner = await sessionFor(auth, 'owner');
    const response = await move.POST!(req(owner, 'POST', MOVE_STAGING, MOVE_BODY, false) as never, channelCtx('alpha', 'staging'));
    assert.equal(response.status, 403);
    assert.deepEqual(await bodyOf(response), { error: { code: 'CSRF_INVALID' } });
    assert.deepEqual(state.moves, [], 'no history row');
    assert.equal(state.channels.find((c) => c.name === 'staging')?.revision, 1, 'revision unchanged');
  });
});

test('P15-X4: unassigned and unknown keys get identical 404 bodies; a viewer of alpha on beta is 404, not 403', async () => {
  await withChannelRoutes(async ({ auth, move }) => {
    const unassigned = await sessionFor(auth, 'unassigned');
    const viewer = await sessionFor(auth, 'viewer');
    const owner = await sessionFor(auth, 'owner');
    const call = (session: SeededSession | null, key: string) =>
      move.POST!(
        req(session, 'POST', `/api/studio/projects/${key}/channels/production/move`, MOVE_BODY) as never,
        channelCtx(key, 'production'),
      );
    const unknown = await call(unassigned, 'missing');
    const hidden = await call(unassigned, 'beta');
    assert.equal(unknown.status, 404, 'unassigned unknown');
    assert.equal(hidden.status, 404, 'unassigned on beta');
    const hiddenText = await hidden.text();
    assert.equal(await unknown.text(), hiddenText, 'unknown and unassigned bodies match');

    // Resource comes from :key. If the resolver ignored it, this would be 403 (viewer of alpha).
    const viewerOnBeta = await call(viewer, 'beta');
    const viewerUnknown = await call(viewer, 'missing');
    assert.equal(viewerOnBeta.status, 404, 'viewer of alpha on beta');
    assert.equal(viewerUnknown.status, 404, 'viewer on unknown');
    const viewerBetaText = await viewerOnBeta.text();
    assert.equal(await viewerUnknown.text(), viewerBetaText, 'viewer: beta and unknown bodies match');

    const ownerUnknown = await call(owner, 'missing');
    assert.equal(ownerUnknown.status, 404, 'owner unknown');
    assert.equal(await ownerUnknown.text(), hiddenText, 'owner unknown and unassigned unknown match');
  });
});

test('P15-X5: a bad :key or :name is 422 with the exact error body before any resolve or write', async () => {
  await withChannelRoutes(async ({ auth, state, move }) => {
    const owner = await sessionFor(auth, 'owner');
    const bad: Array<[string, string, string]> = [
      ['ALPHA', 'staging', 'uppercase key'],
      ['shared', 'staging', 'reserved key'],
      ['ab', 'staging', 'short key'],
      ['alpha', 'Staging', 'uppercase name'],
      ['alpha', '-x', 'leading hyphen name'],
      ['alpha', 'a'.repeat(31), 'long name'],
      ['alpha', 'a_b', 'underscore name'],
    ];
    for (const [key, name, label] of bad) {
      const response = await move.POST!(
        req(owner, 'POST', `/api/studio/projects/${key}/channels/${name}/move`, MOVE_BODY) as never,
        channelCtx(key, name),
      );
      assert.equal(response.status, 422, label);
      assert.deepEqual(await bodyOf(response), { error: { code: 'VALIDATION_ERROR' } }, `${label} exact body`);
    }
    assert.deepEqual(state.moves, [], 'nothing written');
  });
});

test('P15-X6: a move to any release is 422 release_not_found (production and staging, manual and rollback); nothing written', async () => {
  await withChannelRoutes(async ({ auth, state, move }) => {
    const owner = await sessionFor(auth, 'owner');
    const before = JSON.stringify(state.channels);
    const cases: Array<[string, string]> = [
      ['production', 'manual'],
      ['staging', 'manual'],
      ['production', 'rollback'],
      ['staging', 'rollback'],
    ];
    for (const [name, reason] of cases) {
      const label = `${name} ${reason}`;
      const response = await move.POST!(
        req(owner, 'POST', `/api/studio/projects/alpha/channels/${name}/move`, { ...MOVE_BODY, reason }) as never,
        channelCtx('alpha', name),
      );
      assert.equal(response.status, 422, label);
      assert.deepEqual(await bodyOf(response), { error: { code: 'VALIDATION_ERROR', reason: 'release_not_found' } }, `${label} body`);
    }
    assert.deepEqual(state.moves, [], 'no history row');
    assert.equal(JSON.stringify(state.channels), before, 'channel rows unchanged');
  });
});
