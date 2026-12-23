// S3 P18 (P2-R36 on the real routes). Every (route, method) of the project and channel routes
// on disk x anonymous, unassigned, viewer, editor, owner. The table is literal; discovery
// fails when a route file exports a method the table does not list, or the table lists one
// the disk does not have. Real route modules, real services and the real wrapper run; only
// the storage is a small in-memory fake (same overlay pattern as http-channel-resource).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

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

type Json = Record<string, unknown>;
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
type Actor = 'anonymous' | 'unassigned' | 'viewer' | 'editor' | 'owner';
type Handler = (
  request: never,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

/** One row per (route, method). `status` is in ACTORS order. `ownerReason` is the owner's allowed business answer. */
type Row = {
  dir: string;
  method: Method;
  action: string;
  url: string;
  params: Record<string, string>;
  body?: Json;
  status: readonly [number, number, number, number, number];
  ownerReason?: string;
};

const ACTORS: readonly Actor[] = ['anonymous', 'unassigned', 'viewer', 'editor', 'owner'];
const DB_URL = 'mysql://studio-permission-matrix-test';

/** Routes under app/api that are not project or channel routes, with the reason each is out of this table. */
const EXCLUDED: Record<string, string> = {
  'auth/[...nextauth]': 'Auth.js sign-in and CSRF; not defineRoute (P2-R35 deviation)',
  health: 'unauthenticated health probe (P2-R35 allowlist)',
  'cron/housekeeping': 'cron route with its own secret (P2-R64)',
  'studio/session/csrf': 'CSRF issue route; not defineRoute (P2-R35 deviation)',
  'studio/_test/project-read': 'test harness, not a project route; used by http-wrapper.test.ts',
  'studio/_test/wrapper': 'test harness, not a project route; used by http-wrapper.test.ts',
};

// Expected statuses, written literally from the policy: owner passes everything; a project
// route needs an assignment to the project (else 404); a viewer or editor is refused 403 on a
// manage or move action; the shared project list needs any assignment (else 404).
const ROWS: Row[] = [
  { dir: 'studio/projects', method: 'GET', action: 'project.read', url: '/api/studio/projects', params: {}, status: [401, 404, 200, 200, 200] },
  { dir: 'studio/projects', method: 'POST', action: 'project.manage', url: '/api/studio/projects', params: {}, body: { key: 'gamma', name: 'Gamma' }, status: [401, 403, 403, 403, 200] },
  { dir: 'studio/projects/[key]', method: 'GET', action: 'project.read', url: '/api/studio/projects/alpha', params: { key: 'alpha' }, status: [401, 404, 200, 200, 200] },
  { dir: 'studio/projects/[key]', method: 'PATCH', action: 'project.manage', url: '/api/studio/projects/alpha', params: { key: 'alpha' }, body: { name: 'Alpha two' }, status: [401, 404, 403, 403, 200] },
  { dir: 'studio/projects/[key]/archive', method: 'POST', action: 'project.manage', url: '/api/studio/projects/alpha/archive', params: { key: 'alpha' }, body: { confirmKey: 'alpha' }, status: [401, 404, 403, 403, 200] },
  { dir: 'studio/projects/[key]/restore', method: 'POST', action: 'project.manage', url: '/api/studio/projects/alpha/restore', params: { key: 'alpha' }, body: {}, status: [401, 404, 403, 403, 200] },
  { dir: 'studio/projects/[key]/channels', method: 'GET', action: 'project.read', url: '/api/studio/projects/alpha/channels', params: { key: 'alpha' }, status: [401, 404, 200, 200, 200] },
  { dir: 'studio/projects/[key]/channels', method: 'POST', action: 'channel.manage', url: '/api/studio/projects/alpha/channels', params: { key: 'alpha' }, body: { name: 'hotfix', policy: 'latest' }, status: [401, 404, 403, 403, 200] },
  { dir: 'studio/projects/[key]/channels/[name]', method: 'PATCH', action: 'channel.manage', url: '/api/studio/projects/alpha/channels/staging', params: { key: 'alpha', name: 'staging' }, body: { policy: 'latest', expectedRevision: 1 }, status: [401, 404, 403, 403, 200] },
  { dir: 'studio/projects/[key]/channels/[name]', method: 'DELETE', action: 'channel.manage', url: '/api/studio/projects/alpha/channels/staging', params: { key: 'alpha', name: 'staging' }, body: { confirmName: 'staging' }, status: [401, 404, 403, 403, 200] },
  // Owner is allowed; noReleases answers 422 release_not_found, so the owner cell is 422 with that reason.
  { dir: 'studio/projects/[key]/channels/[name]/move', method: 'POST', action: 'channel.move', url: '/api/studio/projects/alpha/channels/staging/move', params: { key: 'alpha', name: 'staging' }, body: { toReleaseId: 'rel-1', reason: 'manual', expectedRevision: 1 }, status: [401, 404, 403, 403, 422], ownerReason: 'release_not_found' },
];

const LOADERS: Record<string, () => Promise<object>> = {
  'studio/projects': () => import('../app/api/studio/projects/route.ts'),
  'studio/projects/[key]': () => import('../app/api/studio/projects/[key]/route.ts'),
  'studio/projects/[key]/archive': () => import('../app/api/studio/projects/[key]/archive/route.ts'),
  'studio/projects/[key]/restore': () => import('../app/api/studio/projects/[key]/restore/route.ts'),
  'studio/projects/[key]/channels': () => import('../app/api/studio/projects/[key]/channels/route.ts'),
  'studio/projects/[key]/channels/[name]': () => import('../app/api/studio/projects/[key]/channels/[name]/route.ts'),
  'studio/projects/[key]/channels/[name]/move': () => import('../app/api/studio/projects/[key]/channels/[name]/move/route.ts'),
};

const API_DIR = fileURLToPath(new URL('../app/api/', import.meta.url));

/** Every route.ts under app/api, keyed by its directory, with the methods it exports. */
function routeFilesOnDisk(dir: string = API_DIR, prefix = ''): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      for (const [key, methods] of routeFilesOnDisk(join(dir, entry.name), rel)) found.set(key, methods);
    } else if (entry.name === 'route.ts') {
      const source = readFileSync(join(dir, entry.name), 'utf8');
      const methods = [...source.matchAll(/^export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/gm)].map((m) => m[1]!);
      found.set(prefix, methods.sort());
    }
  }
  return found;
}

test('P18 discovery: the table lists every method of every project and channel route file, and nothing else', () => {
  const onDisk = routeFilesOnDisk();
  for (const name of Object.keys(EXCLUDED)) {
    assert.ok(onDisk.has(name), `excluded route ${name} must still exist on disk`);
  }
  const expected = new Map<string, string[]>();
  for (const row of ROWS) {
    expected.set(row.dir, [...(expected.get(row.dir) ?? []), row.method].sort());
  }
  const actual = new Map([...onDisk].filter(([dir]) => !Object.hasOwn(EXCLUDED, dir)));
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort(), 'route directories on disk and in the table differ');
  for (const [dir, methods] of expected) {
    assert.deepEqual(actual.get(dir), methods, `methods exported by ${dir}/route.ts`);
  }
  assert.deepEqual([...expected.keys()].sort(), Object.keys(LOADERS).sort(), 'every table directory has a loader');
});

// ---- in-memory storage ------------------------------------------------------

type World = { projects: Json[]; channels: Json[]; moves: Json[] };
let world: World = freshWorld();
let seq = 0;

function freshWorld(): World {
  return {
    projects: [
      { id: 'p-alpha', key: 'alpha', name: 'Alpha', note: null, packageVersion: null, imageHosts: [], status: 'active', archivedAt: null },
    ],
    channels: [
      { id: 'c-alpha-prod', projectId: 'p-alpha', name: 'production', policy: 'latest', releaseId: null, revision: 1 },
      { id: 'c-alpha-stg', projectId: 'p-alpha', name: 'staging', policy: 'pinned', releaseId: null, revision: 1 },
    ],
    moves: [],
  };
}

function pick(row: Json, select?: Record<string, boolean>): Json {
  if (select === undefined) return { ...row };
  return Object.fromEntries(Object.entries(select).filter(([, on]) => on).map(([field]) => [field, row[field]]));
}

function storage(auth: ReturnType<typeof createAuthTestDb>): StudioDb {
  type Where = { id?: string; key?: string | { gt: string }; status?: string; projectId?: string; revision?: number; projectKey?: string };
  const project = {
    async findUnique({ where, select }: { where: Where; select?: Record<string, boolean> }) {
      const row = world.projects.find((p) => (where.key !== undefined ? p.key === where.key : p.id === where.id));
      return row ? pick(row, select) : null;
    },
    async findMany({ where, take, select }: { where: Where & { id?: { in: string[] } }; take?: number; select?: Record<string, boolean> }) {
      const rows = world.projects
        .filter((p) => where.key === undefined || (typeof where.key === 'object' && String(p.key) > where.key.gt))
        .filter((p) => where.status === undefined || p.status === where.status)
        .filter((p) => where.id === undefined || where.id.in.includes(String(p.id)))
        .sort((a, b) => String(a.key).localeCompare(String(b.key)));
      return (take === undefined ? rows : rows.slice(0, take)).map((p) => pick(p, select));
    },
    async create({ data, select }: { data: Json; select?: Record<string, boolean> }) {
      seq += 1;
      const row = { id: `p-new-${seq}`, imageHosts: [], note: null, packageVersion: null, status: 'active', archivedAt: null, ...data };
      world.projects.push(row);
      return pick(row, select);
    },
    async update({ where, data, select }: { where: { id: string }; data: Json; select?: Record<string, boolean> }) {
      const row = world.projects.find((p) => p.id === where.id)!;
      Object.assign(row, data);
      return pick(row, select);
    },
  };
  const channel = {
    async findMany({ where, select }: { where: { projectId: string }; select?: Record<string, boolean> }) {
      return world.channels.filter((c) => c.projectId === where.projectId).map((c) => pick(c, select));
    },
    async create({ data }: { data: Json }) {
      seq += 1;
      world.channels.push({ id: `c-new-${seq}`, releaseId: null, ...data });
      return { id: `c-new-${seq}` };
    },
    async updateMany({ where, data }: { where: Where & { id: string }; data: Json }) {
      const hit = world.channels.filter(
        (c) => c.id === where.id && (where.projectId === undefined || c.projectId === where.projectId) && (where.revision === undefined || c.revision === where.revision),
      );
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    },
    async deleteMany({ where }: { where: { id: string; projectId: string } }) {
      const before = world.channels.length;
      world.channels = world.channels.filter((c) => !(c.id === where.id && c.projectId === where.projectId));
      return { count: before - world.channels.length };
    },
  };
  const channelMove = {
    async findMany({ where, select }: { where: { projectKey: string }; select?: Record<string, boolean> }) {
      return world.moves.filter((m) => m.projectKey === where.projectKey).map((m) => pick(m, select));
    },
    async create({ data }: { data: Json }) {
      world.moves.push({ ...data });
      return { id: `m-${world.moves.length}` };
    },
  };
  const lockProject = async (key: string) => {
    const row = world.projects.find((p) => p.key === key);
    if (row === undefined) return null;
    return { project: { ...row }, channels: world.channels.filter((c) => c.projectId === row.id).map((c) => ({ ...c })) };
  };
  const authTransaction = auth.$transaction.bind(auth);
  return Object.assign(auth, {
    project,
    channel,
    channelMove,
    $transaction: (fn: (tx: object) => Promise<unknown>, options?: { maxWait?: number; timeout?: number }) =>
      authTransaction((tx) => fn(Object.assign(tx, { project, channel, channelMove, lockProject })), options),
  }) as unknown as StudioDb;
}

// ---- matrix -----------------------------------------------------------------

function snapshot(auth: ReturnType<typeof createAuthTestDb>): string {
  return JSON.stringify({ world, audits: auth.__audits.length });
}

function requestFor(session: SeededSession | null, row: Row): Request {
  const headers =
    session === null
      ? new Headers({ host: 'localhost:3000', 'x-forwarded-proto': 'http', origin: HTTP_TEST_ORIGIN, 'content-type': 'application/json' })
      : actionHeaders(session.plain, session.csrf);
  const init = { method: row.method, headers, body: row.body === undefined ? undefined : JSON.stringify(row.body) };
  return asStudioRequest(`${HTTP_TEST_ORIGIN}${row.url}`, init) as never;
}

async function withMatrix(
  run: (ctx: { auth: ReturnType<typeof createAuthTestDb>; sessions: Record<Actor, SeededSession | null>; routes: Record<string, Record<string, Handler | undefined>> }) => Promise<void>,
) {
  process.env.DATABASE_URL = DB_URL;
  process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;
  // The routes read the real clock, so sessions are seeded live.
  const auth = createAuthTestDb(() => new Date());
  const sessions: Record<Actor, SeededSession | null> = {
    anonymous: null,
    unassigned: await seedSession(auth, new Date(), 'member'),
    viewer: await seedSession(auth, new Date(), 'member', { projects: { 'p-alpha': 'viewer' } }),
    editor: await seedSession(auth, new Date(), 'member', { projects: { 'p-alpha': 'editor' } }),
    owner: await seedSession(auth, new Date(), 'owner'),
  };
  const loaded = await Promise.all(Object.entries(LOADERS).map(async ([dir, load]) => [dir, await load()] as const));
  const routes = Object.fromEntries(loaded) as unknown as Record<string, Record<string, Handler | undefined>>;
  setSharedStudioDbForTests(storage(auth), DB_URL);
  try {
    await run({ auth, sessions, routes });
  } finally {
    setSharedStudioDbForTests(undefined);
  }
}

test('P18 control: an owner PATCH on the real route changes stored state, so an unchanged snapshot means a denial wrote nothing', async () => {
  await withMatrix(async ({ auth, sessions, routes }) => {
    world = freshWorld();
    const before = snapshot(auth);
    const row = ROWS.find((r) => r.method === 'PATCH' && r.dir === 'studio/projects/[key]')!;
    const response = await routes[row.dir]![row.method]!(requestFor(sessions.owner, row) as never, { params: Promise.resolve(row.params) });
    assert.equal(response.status, 200);
    assert.notEqual(snapshot(auth), before, 'the snapshot sees a real write');
    assert.equal(world.projects[0]!.name, 'Alpha two');
  });
});

test('P18 matrix: each (route, method) x actor has the literal status; a non-2xx answer writes nothing', async () => {
  await withMatrix(async ({ auth, sessions, routes }) => {
    const mismatches: string[] = [];
    for (const row of ROWS) {
      const handler = routes[row.dir]![row.method]!;
      for (const [index, actor] of ACTORS.entries()) {
        world = freshWorld();
        const before = snapshot(auth);
        const response = await handler(requestFor(sessions[actor], row) as never, { params: Promise.resolve(row.params) });
        const label = `${row.action} ${row.method} ${row.url} as ${actor}`;
        const body = (await response.json()) as { error?: { reason?: string } };
        if (response.status !== row.status[index]) {
          mismatches.push(`${label}: got ${response.status}, expected ${row.status[index]}`);
        }
        if (actor === 'owner' && row.ownerReason !== undefined && body.error?.reason !== row.ownerReason) {
          mismatches.push(`${label}: reason ${String(body.error?.reason)}, expected ${row.ownerReason}`);
        }
        if (!response.ok && snapshot(auth) !== before) {
          mismatches.push(`${label}: answered ${response.status} but wrote state`);
        }
      }
    }
    world = freshWorld();
    assert.deepEqual(mismatches, []);
  });
});
