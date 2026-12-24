import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { hmacIpNormalized, loadAuditIpPepperConfig } from '../src/server/audit/audit-pepper.ts';
import { normalizeIpForAudit } from '../src/server/audit/ip-normalize.ts';
import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { REVISION_MAX } from '../src/server/projects/project-validation.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  type SeededSession,
  seedSession,
} from './http-test-helpers.ts';

// S4 P12b: POST /api/studio/tokens/[scope]/import (the real route, the real wrapper, previewTokenImport and
// applyTokenImport; storage is an in-memory fake with project, draft and lockProject, and the auth fixture for
// audit rows). The permission rows are in routes-permission-matrix.test.ts. This file covers the path key, a body
// refused the same way for every actor and key, the 404 for an unknown and an unassigned key (same body, headers,
// and lookups), the preview and apply, the revision rules, the archived 409, the shared row staying untouched,
// the audit row (requestId, clientIp, projectId), the query, CSRF, origin, the size cap, and the declared action.

const DB_URL = 'mysql://studio-token-import-project-test';
process.env.DATABASE_URL = DB_URL;
process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;

type Json = Record<string, unknown>;
type Actor = 'anonymous' | 'unassigned' | 'viewer' | 'editor' | 'owner' | 'other';
type Handler = (request: never, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const { POST } = (await import('../app/api/studio/tokens/[scope]/import/route.ts')) as { POST: Handler };
const ROUTE_SOURCE = new URL('../app/api/studio/tokens/[scope]/import/route.ts', import.meta.url);

const SHARED_DOC = { schemaVersion: 1, values: { 'builder-text': { light: '#101010' } } };
const CLEAN_ALPHA = { 'builder-accent': { light: '#0f766e' }, 'builder-text': { light: '#202020' } };
// builder-accent is accepted; builder-surface is a url() value, so the parser ignores it and lists its name.
const PASTE = `.cms-core { --builder-accent: #1d4ed8; --builder-surface: url(https://marker.test/SECRET-PASTE-MARKER.png) }`;
const PREVIEW_BODY = { css: PASTE };
const APPLY_BODY = { css: PASTE, apply: { expectedRevision: 2 } };
const SAME_BODY = { css: '.cms-core { --builder-accent: #0f766e }', apply: { expectedRevision: 2 } };
const CLIENT_IP = '203.0.113.5';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type WorldOptions = { archived?: boolean; orphan?: boolean };
type World = { projects: Json[]; drafts: Json[]; seq: number; keyLookups: number; reads: number; writes: number };
let world: World = freshWorld();

function freshWorld({ archived = false, orphan = false }: WorldOptions = {}): World {
  const alphaValues: Json = { ...CLEAN_ALPHA };
  if (orphan) alphaValues['builder-gone'] = { light: '#000000' };
  return {
    projects: [
      { id: 'p-alpha', key: 'alpha', name: 'Alpha', status: archived ? 'archived' : 'active' },
      { id: 'p-beta', key: 'beta', name: 'Beta', status: 'active' },
    ],
    drafts: [
      { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', revision: 3, checksum: 'seed', doc: SHARED_DOC },
      { id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', revision: 2, checksum: 'seed', doc: { schemaVersion: 1, values: alphaValues } },
    ],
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
      // Only the key lookup is counted: the path resolution the body gate must come before.
      if (where.key !== undefined) world.keyLookups += 1;
      const row = world.projects.find((p) => (where.key !== undefined ? p.key === where.key : p.id === where.id));
      return row ? pick(row, select) : null;
    },
  };
  const draft = {
    async findUnique({ where, select }: { where: { kind_scope_key: { kind: string; scope: string; key: string } }; select?: Record<string, boolean> }) {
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
  run: (session: (name: Actor) => Promise<SeededSession | null>, auth: ReturnType<typeof createAuthTestDb>) => Promise<void>,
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
    other: await seedSession(auth, new Date(), 'member', { projects: { 'p-beta': 'editor' } }),
  };
  setSharedStudioDbForTests(storage(auth), DB_URL);
  try {
    await run(async (name) => sessions[name], auth);
  } finally {
    setSharedStudioDbForTests(undefined);
  }
}

type PostOptions = { query?: string; omitCsrf?: boolean; origin?: string; rawBody?: string; headers?: Record<string, string> };

/** One request. The counters are reset first, so after a call they describe that call only. */
async function post(session: SeededSession | null, key: string, body: unknown, options: PostOptions = {}): Promise<Response> {
  let headers: Headers;
  if (session === null) {
    headers = new Headers({
      host: 'localhost:3000',
      'x-forwarded-proto': 'http',
      origin: HTTP_TEST_ORIGIN,
      'content-type': 'application/json',
    });
  } else {
    headers = actionHeaders(session.plain, session.csrf, options.headers);
    if (options.omitCsrf) {
      for (const name of [...headers.keys()]) {
        if (name.includes('csrf')) headers.delete(name);
      }
    }
  }
  if (options.origin !== undefined) headers.set('origin', options.origin);
  const url = `${HTTP_TEST_ORIGIN}/api/studio/tokens/${key}/import${options.query ?? ''}`;
  const text = options.rawBody ?? JSON.stringify(body);
  world.keyLookups = 0;
  world.reads = 0;
  world.writes = 0;
  const request = asStudioRequest(url, { method: 'POST', headers, body: text });
  return POST(request as never, { params: Promise.resolve({ scope: key }) });
}

/**
 * Every token row and every draft.import audit (with its IP rows). Taken before a request, compared after it.
 * Other audit actions are not part of it: a CSRF rejection audits `csrf.reject` by design, and the CSRF test says so.
 */
function snapshot(auth: ReturnType<typeof createAuthTestDb>): string {
  const importAuditIds = new Set(importAudits(auth).map((row) => row.id));
  return JSON.stringify({
    drafts: world.drafts,
    audits: importAudits(auth),
    ips: auth.__auditIpRows.filter((row) => importAuditIds.has(row.auditId)),
  });
}

function importAudits(auth: ReturnType<typeof createAuthTestDb>): Json[] {
  return auth.__audits.filter((row) => row.action === 'draft.import');
}

/** Sets the trusted Vercel IP header and a pepper for the call, then restores process.env. */
async function withVercelClientIp<T>(fn: () => Promise<T>): Promise<T> {
  const keys = ['VERCEL', 'AUDIT_IP_PEPPER_CURRENT', 'AUDIT_IP_PEPPER_1'] as const;
  const saved = keys.map((key) => [key, process.env[key]] as const);
  process.env.VERCEL = '1';
  process.env.AUDIT_IP_PEPPER_CURRENT = '1';
  process.env.AUDIT_IP_PEPPER_1 = randomBytes(32).toString('hex');
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('an editor previews a paste on the project: 200, no-store, the server counts, and nothing is written or audited', async () => {
  await withRoute({}, async (session, auth) => {
    const before = snapshot(auth);
    const response = await post(await session('editor'), 'alpha', PREVIEW_BODY);
    const text = await response.text();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(JSON.parse(text), {
      scope: 'alpha',
      revision: 2,
      acceptedCount: 1,
      ignoredCount: 1,
      accepted: ['builder-accent'],
      ignored: ['builder-surface'],
    });
    assert.equal(text.includes('SECRET-PASTE-MARKER'), false, 'the pasted url() value is never echoed');
    assert.equal(world.writes, 0, 'a preview writes no draft row');
    assert.equal(snapshot(auth), before, 'a preview changes no row and adds no audit');
  });
});

test('the owner applies a paste to the project: one write under the path key, merged with orphans dropped, shared untouched, one audit', async () => {
  await withRoute({ orphan: true }, async (session, auth) => {
    const owner = await session('owner');
    const sharedBefore = JSON.stringify(storedRow('shared'));
    const response = await post(owner, 'alpha', APPLY_BODY);
    const text = await response.text();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(JSON.parse(text), { scope: 'alpha', revision: 3, changed: true, acceptedCount: 1, ignoredCount: 1 });
    assert.equal(text.includes('SECRET-PASTE-MARKER'), false);
    assert.equal(world.writes, 1);
    assert.equal(storedRow('alpha')?.revision, 3);
    // Merged: builder-text is kept because the paste does not name it; builder-gone is an orphan, so it is dropped.
    assert.deepEqual(storedRow('alpha')?.doc, {
      schemaVersion: 1,
      values: { 'builder-accent': { light: '#1d4ed8' }, 'builder-text': { light: '#202020' } },
    });
    assert.equal(JSON.stringify(storedRow('shared')), sharedBefore, 'the shared row is the same as before');

    const audits = importAudits(auth);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.actorId, owner!.memberId);
    assert.equal(audits[0]!.action, 'draft.import');
    assert.equal(audits[0]!.targetType, 'draft');
    assert.equal(audits[0]!.projectId, 'p-alpha');
    assert.deepEqual(audits[0]!.meta, { acceptedCount: 1, ignoredCount: 1 });
    assert.equal(JSON.stringify(audits[0]).includes('SECRET-PASTE-MARKER'), false, 'the audit carries no CSS');
  });
});

test('the apply audit row carries requestId and clientIp (the AuditIp row for the same audit id)', async () => {
  await withRoute({}, async (session, auth) => {
    await withVercelClientIp(async () => {
      const response = await post(await session('owner'), 'alpha', APPLY_BODY, {
        headers: { 'x-vercel-forwarded-for': CLIENT_IP },
      });
      assert.equal(response.status, 200);
      assert.equal(world.writes, 1);

      const audits = importAudits(auth);
      assert.equal(audits.length, 1);
      const audit = audits[0]!;
      assert.match(String(audit.requestId), UUID_RE, 'the audit row carries the request id');
      const expected = hmacIpNormalized(normalizeIpForAudit(CLIENT_IP)!, loadAuditIpPepperConfig(process.env)).ipHmac;
      const ipRows = auth.__auditIpRows.filter((row) => row.auditId === audit.id);
      assert.equal(ipRows.length, 1, 'the audit row has one client IP row');
      assert.equal(ipRows[0]!.ipHmac, expected, 'the client IP is the trusted Vercel header, hashed');
    });
  });
});

test('a paste that changes nothing answers changed false, keeps the revision and writes and audits nothing', async () => {
  await withRoute({}, async (session, auth) => {
    const before = snapshot(auth);
    const response = await post(await session('editor'), 'alpha', SAME_BODY);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { scope: 'alpha', revision: 2, changed: false, acceptedCount: 1, ignoredCount: 0 });
    assert.equal(world.writes, 0);
    assert.equal(storedRow('alpha')?.revision, 2);
    assert.equal(snapshot(auth), before, 'nothing written and nothing audited after this request');
  });
});

test('a paste with nothing accepted answers changed false and writes and audits nothing', async () => {
  await withRoute({}, async (session, auth) => {
    const before = snapshot(auth);
    const onlyIgnored = { css: '.cms-core { --builder-surface: url(https://marker.test/a.png) }', apply: { expectedRevision: 2 } };
    const response = await post(await session('owner'), 'alpha', onlyIgnored);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { scope: 'alpha', revision: 2, changed: false, acceptedCount: 0, ignoredCount: 1 });
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'nothing written and nothing audited after this request');
  });
});

test('a stale revision is 409 stale and writes and audits nothing, including when the content is unchanged', async () => {
  await withRoute({}, async (session, auth) => {
    const owner = await session('owner');
    const before = snapshot(auth);

    const changed = await post(owner, 'alpha', { css: PASTE, apply: { expectedRevision: 1 } });
    assert.equal(changed.status, 409);
    assert.deepEqual(await changed.json(), { error: { code: 'CONFLICT', reason: 'stale' } });
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'a stale apply writes and audits nothing (after the changed request)');

    const unchanged = await post(owner, 'alpha', { css: '.cms-core { --builder-accent: #0f766e }', apply: { expectedRevision: 1 } });
    assert.equal(unchanged.status, 409, 'the revision is checked before the no-change return');
    assert.deepEqual(await unchanged.json(), { error: { code: 'CONFLICT', reason: 'stale' } });
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'a stale apply writes and audits nothing (after the unchanged request)');
    assert.equal(storedRow('alpha')?.revision, 2);
  });
});

test('a body the schema refuses is 422 for every actor and every key, the same answer, before any key lookup, read or write', async () => {
  const refused: unknown[] = [
    {},
    { css: 1 },
    { ...PREVIEW_BODY, scope: 'alpha' },
    { ...PREVIEW_BODY, apply: { expectedRevision: 2, extra: 1 } },
    { css: PASTE, apply: { expectedRevision: -1 } },
    { css: PASTE, apply: { expectedRevision: 1.5 } },
    { css: PASTE, apply: { expectedRevision: '3' } },
    { css: PASTE, apply: { expectedRevision: null } },
    { css: PASTE, apply: { expectedRevision: REVISION_MAX + 1 } },
    { css: PASTE, apply: {} },
    { css: PASTE, apply: true },
    { css: PASTE, apply: null },
    { css: 'x'.repeat(60001) },
  ];
  await withRoute({}, async (session, auth) => {
    for (const body of refused) {
      const texts: string[] = [];
      // alpha is assigned to the editor, beta is assigned to `other`, gamma is no project: all must answer alike.
      for (const key of ['alpha', 'beta', 'gamma']) {
        for (const actor of ['unassigned', 'viewer', 'editor', 'owner', 'other'] as const) {
          const before = snapshot(auth);
          const response = await post(await session(actor), key, body);
          assert.equal(response.status, 422, `${JSON.stringify(body).slice(0, 120)} to ${key} as ${actor}`);
          assert.equal(response.headers.get('cache-control'), 'no-store');
          texts.push(await response.text());
          assert.equal(world.keyLookups, 0, 'the body is refused before the project is looked up');
          assert.equal(world.reads, 0);
          assert.equal(world.writes, 0);
          assert.equal(snapshot(auth), before, 'nothing written after this request');
        }
      }
      assert.equal(new Set(texts).size, 1, `one answer for every key and actor: ${JSON.stringify(body).slice(0, 120)}`);
    }
  });
});

test('a css of exactly 60000 characters is accepted at the limit (60001 is 422, in the refused rows above)', async () => {
  await withRoute({}, async (session, auth) => {
    // The parser strips comments, so padding inside one keeps the body at the limit and writes nothing.
    const padding = `/*${'x'.repeat(59996)}*/`;
    assert.equal(padding.length, 60000);
    const before = snapshot(auth);
    const response = await post(await session('owner'), 'alpha', { css: padding });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { scope: 'alpha', revision: 2, accepted: [], acceptedCount: 0, ignored: [], ignoredCount: 0 });
    assert.equal(snapshot(auth), before, 'nothing written after this request');
  });
});

test('the path key must be a project key: ALPHA and the reserved shared are 422 for every signed-in actor, before any key lookup or read', async () => {
  await withRoute({}, async (session, auth) => {
    for (const actor of ['unassigned', 'viewer', 'editor', 'owner', 'other'] as const) {
      const before = snapshot(auth);
      const response = await post(await session(actor), 'ALPHA', PREVIEW_BODY);
      assert.equal(response.status, 422, actor);
      assert.equal(world.keyLookups, 0, 'the key is refused before the project is looked up');
      assert.equal(world.reads, 0);
      assert.equal(world.writes, 0);
      assert.equal(snapshot(auth), before, 'nothing written after this request');
    }
    // shared never reaches this file through routing (the static segment wins), and this route refuses it anyway.
    const reserved = await post(await session('owner'), 'shared', APPLY_BODY);
    assert.equal(reserved.status, 422);
    assert.equal(world.writes, 0);
  });
});

test('an unknown key and an unassigned key give the same 404 body and headers for a member, with the same lookups, and nothing is written', async () => {
  await withRoute({}, async (session, auth) => {
    const editor = await session('editor');
    const unassigned = await session('unassigned');
    const before = snapshot(auth);

    const editorUnknown = await post(editor, 'gamma', APPLY_BODY);
    const unknownLookups = world.keyLookups;
    const unknownReads = world.reads;
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'nothing written after the unknown-key request');

    const editorOther = await post(editor, 'beta', APPLY_BODY);
    const otherLookups = world.keyLookups;
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'nothing written after the unassigned-project request');

    const unassignedUnknown = await post(unassigned, 'gamma', APPLY_BODY);
    const unassignedAlpha = await post(unassigned, 'alpha', APPLY_BODY);
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'nothing written after the unassigned requests');

    const all = [editorUnknown, editorOther, unassignedUnknown, unassignedAlpha];
    for (const response of all) assert.equal(response.status, 404);
    const reference = await editorUnknown.text();
    assert.equal(await editorOther.text(), reference, 'an editor cannot tell an unassigned project from an unknown key');
    assert.equal(await unassignedUnknown.text(), reference);
    assert.equal(await unassignedAlpha.text(), reference);
    const headers = all.map((r) => JSON.stringify([...r.headers.entries()].sort()));
    assert.equal(new Set(headers).size, 1, 'the same headers for every case');
    // Same lookups: one key lookup each, and no token row is read.
    assert.equal(unknownLookups, 1);
    assert.equal(otherLookups, 1);
    assert.equal(unknownReads, 0);
  });
});

test('an owner gets 404 for an unknown key with the same body a member gets, and creates nothing', async () => {
  await withRoute({}, async (session, auth) => {
    const before = snapshot(auth);
    const owner = await post(await session('owner'), 'gamma', APPLY_BODY);
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'nothing written after the owner request');
    const member = await post(await session('editor'), 'gamma', APPLY_BODY);
    assert.equal(world.writes, 0);

    assert.equal(owner.status, 404);
    assert.equal(await owner.text(), await member.text());
    assert.equal(world.drafts.some((d) => d.scope === 'gamma'), false);
  });
});

test('a viewer of the project is 403 for a valid body, and no token row is read or written', async () => {
  await withRoute({}, async (session, auth) => {
    const before = snapshot(auth);
    const response = await post(await session('viewer'), 'alpha', APPLY_BODY);

    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: { code: 'FORBIDDEN' } });
    assert.equal(world.reads, 0);
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'nothing written after this request');
  });
});

test('an archived project is 409 project_archived for preview and apply, for an editor and an owner, and stays archived', async () => {
  await withRoute({ archived: true }, async (session, auth) => {
    const before = snapshot(auth);
    for (const actor of ['editor', 'owner'] as const) {
      for (const body of [PREVIEW_BODY, APPLY_BODY]) {
        const response = await post(await session(actor), 'alpha', body);
        assert.equal(response.status, 409, actor);
        assert.deepEqual(await response.json(), { error: { code: 'CONFLICT', reason: 'project_archived' } });
        assert.equal(world.writes, 0);
        assert.equal(snapshot(auth), before, 'nothing written after this request');
      }
    }
    assert.equal(world.projects.find((p) => p.key === 'alpha')?.status, 'archived');
    assert.equal(storedRow('alpha')?.revision, 2);
  });
});

test('the query must be empty: a scope in the query is 422 and writes nothing', async () => {
  await withRoute({}, async (session, auth) => {
    const before = snapshot(auth);
    const response = await post(await session('owner'), 'alpha', APPLY_BODY, { query: '?scope=beta' });

    assert.equal(response.status, 422);
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'nothing written after this request');
  });
});

test('a missing CSRF token is 403 CSRF_INVALID and writes nothing', async () => {
  await withRoute({}, async (session, auth) => {
    const before = snapshot(auth);
    const response = await post(await session('editor'), 'alpha', APPLY_BODY, { omitCsrf: true });

    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: { code: 'CSRF_INVALID' } });
    assert.equal(snapshot(auth), before, 'nothing written after this request');
    assert.deepEqual(
      auth.__audits.map((row) => row.action),
      ['csrf.reject'],
      'the only audit row is the CSRF rejection itself',
    );
  });
});

test('a cross-origin write is 403 and writes nothing', async () => {
  await withRoute({}, async (session, auth) => {
    const before = snapshot(auth);
    const response = await post(await session('editor'), 'alpha', APPLY_BODY, { origin: 'http://attacker.test' });

    assert.equal(response.status, 403);
    assert.equal(snapshot(auth), before, 'nothing written after this request');
  });
});

test('a body over 64 KiB is 413 and writes nothing', async () => {
  await withRoute({}, async (session, auth) => {
    const before = snapshot(auth);
    const response = await post(await session('editor'), 'alpha', undefined, { rawBody: 'x'.repeat(65 * 1024) });

    assert.equal(response.status, 413);
    assert.equal(snapshot(auth), before, 'nothing written after this request');
  });
});

test('an anonymous request is 401 and writes nothing', async () => {
  await withRoute({}, async (session, auth) => {
    const before = snapshot(auth);
    const response = await post(await session('anonymous'), 'alpha', APPLY_BODY);

    assert.equal(response.status, 401);
    assert.equal(snapshot(auth), before, 'nothing written after this request');
  });
});

test('the declared action is draft.edit, read from the route source, and an editor of the project gets through it', async () => {
  // Behaviour does distinguish the two actions here: draft.edit admits an editor of this project, while
  // draft.edit.shared admits only the owner, so a swapped action turns the editor's 200 into 403 (see the
  // preview test above). The source pin covers the literal itself.
  const source = readFileSync(ROUTE_SOURCE, 'utf8');
  assert.deepEqual(source.match(/action: '[^']*'/g), ["action: 'draft.edit'"]);
});
