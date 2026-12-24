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

// S4 P12a: POST /api/studio/tokens/shared/import (the real route, the real wrapper, previewTokenImport and
// applyTokenImport; storage is the auth fixture with a draft delegate that counts reads and writes). The
// permission rows are in routes-permission-matrix.test.ts. This file covers the preview (no write, no audit,
// no echo of the pasted CSS), the apply (one write and one draft.import audit with counts only), the revision
// rules, the body (refused before any token read, the same answer for every signed-in actor), the query,
// CSRF, origin, the size cap, and no-store.

// The route reads the environment when it is imported, so it is set before the dynamic import below.
const DB_URL = 'mysql://studio-token-import-shared-test';
process.env.DATABASE_URL = DB_URL;
process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;

type Json = Record<string, unknown>;
type Actor = 'anonymous' | 'unassigned' | 'editor' | 'owner';
type Handler = (request: never, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const { POST } = (await import('../app/api/studio/tokens/shared/import/route.ts')) as { POST: Handler };

const SEED_VALUES = { 'builder-text': { light: '#101010' } };
// builder-accent is accepted; builder-surface is a url() value, so the parser ignores it and lists its name.
const PASTE = `.cms-core { --builder-accent: #1d4ed8; --builder-surface: url(https://marker.test/SECRET-PASTE-MARKER.png) }`;
const PREVIEW_BODY = { css: PASTE };
const APPLY_BODY = { css: PASTE, apply: { expectedRevision: 3 } };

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

async function withRoute(
  run: (session: (name: Actor) => Promise<SeededSession | null>, auth: ReturnType<typeof createAuthTestDb>) => Promise<void>,
) {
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
    await run(async (name) => sessions[name], auth);
  } finally {
    setSharedStudioDbForTests(undefined);
  }
}

type PostOptions = { query?: string; omitCsrf?: boolean; origin?: string; rawBody?: string; headers?: Record<string, string> };

async function post(session: SeededSession | null, body: unknown, options: PostOptions = {}): Promise<Response> {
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
  const url = `${HTTP_TEST_ORIGIN}/api/studio/tokens/shared/import${options.query ?? ''}`;
  const text = options.rawBody ?? JSON.stringify(body);
  const request = asStudioRequest(url, { method: 'POST', headers, body: text });
  return POST(request as never, { params: Promise.resolve({}) });
}

function storedShared(): Json {
  return world.drafts.find((d) => d.scope === 'shared')!;
}

function importAudits(auth: ReturnType<typeof createAuthTestDb>): Json[] {
  return auth.__audits.filter((row) => row.action === 'draft.import');
}

/** Everything a write or an audit would change. Taken before a request, compared after it. */
function snapshot(auth: ReturnType<typeof createAuthTestDb>): string {
  return JSON.stringify({ drafts: world.drafts, audits: auth.__audits, ips: auth.__auditIpRows });
}

const CLIENT_IP = '203.0.113.5';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

test('the owner previews a paste: 200, no-store, the server counts, and nothing is written or audited', async () => {
  await withRoute(async (session, auth) => {
    const response = await post(await session('owner'), PREVIEW_BODY);
    const text = await response.text();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(JSON.parse(text), {
      scope: 'shared',
      revision: 3,
      acceptedCount: 1,
      ignoredCount: 1,
      accepted: ['builder-accent'],
      ignored: ['builder-surface'],
    });
    // The pasted url() value is never echoed; only the names the service returns are.
    assert.equal(text.includes('SECRET-PASTE-MARKER'), false);
    assert.equal(world.writes, 0, 'a preview writes no draft row');
    assert.equal(auth.__audits.length, 0, 'a preview audits nothing');
    assert.deepEqual(storedShared().doc, { schemaVersion: 1, values: SEED_VALUES });
  });
});

test('the owner applies a paste: 200, one write, the merged document, and one draft.import audit with counts only', async () => {
  await withRoute(async (session, auth) => {
    const owner = await session('owner');
    const response = await post(owner, APPLY_BODY);
    const text = await response.text();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(JSON.parse(text), {
      scope: 'shared',
      revision: 4,
      changed: true,
      acceptedCount: 1,
      ignoredCount: 1,
    });
    assert.equal(text.includes('SECRET-PASTE-MARKER'), false);
    assert.equal(world.writes, 1);
    assert.equal(storedShared().revision, 4);
    // Merged, not replaced: the seeded builder-text stays because the paste does not name it.
    assert.deepEqual(storedShared().doc, {
      schemaVersion: 1,
      values: { 'builder-text': { light: '#101010' }, 'builder-accent': { light: '#1d4ed8' } },
    });

    const audits = importAudits(auth);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.actorId, owner!.memberId);
    assert.equal(audits[0]!.targetType, 'draft');
    assert.equal(audits[0]!.projectId ?? null, null);
    assert.deepEqual(audits[0]!.meta, { acceptedCount: 1, ignoredCount: 1 });
    assert.equal(JSON.stringify(audits[0]).includes('SECRET-PASTE-MARKER'), false, 'the audit carries no CSS');
  });
});

test('a paste that changes nothing answers changed false, keeps the revision and writes and audits nothing', async () => {
  await withRoute(async (session, auth) => {
    const same = { css: '.cms-core { --builder-text: #101010 }', apply: { expectedRevision: 3 } };
    const response = await post(await session('owner'), same);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      scope: 'shared',
      revision: 3,
      changed: false,
      acceptedCount: 1,
      ignoredCount: 0,
    });
    assert.equal(world.writes, 0);
    assert.equal(storedShared().revision, 3);
    assert.equal(importAudits(auth).length, 0);
  });
});

test('a paste with nothing accepted answers changed false and writes and audits nothing', async () => {
  await withRoute(async (session, auth) => {
    const onlyIgnored = { css: '.cms-core { --builder-surface: url(https://marker.test/a.png) }', apply: { expectedRevision: 3 } };
    const response = await post(await session('owner'), onlyIgnored);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      scope: 'shared',
      revision: 3,
      changed: false,
      acceptedCount: 0,
      ignoredCount: 1,
    });
    assert.equal(world.writes, 0);
    assert.equal(importAudits(auth).length, 0);
  });
});

test('a stale revision is 409 stale and writes and audits nothing, including when the content is unchanged', async () => {
  await withRoute(async (session, auth) => {
    const owner = await session('owner');
    const before = snapshot(auth);
    const changed = await post(owner, { css: PASTE, apply: { expectedRevision: 2 } });
    assert.equal(changed.status, 409);
    assert.deepEqual(await changed.json(), { error: { code: 'CONFLICT', reason: 'stale' } });
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'nothing written after the changed request');

    const unchanged = await post(owner, { css: '.cms-core { --builder-text: #101010 }', apply: { expectedRevision: 2 } });
    assert.equal(unchanged.status, 409, 'the revision is checked before the no-change return');
    assert.deepEqual(await unchanged.json(), { error: { code: 'CONFLICT', reason: 'stale' } });
    assert.equal(world.writes, 0);
    assert.equal(snapshot(auth), before, 'nothing written after the unchanged request');

    assert.equal(storedShared().revision, 3);
    assert.equal(importAudits(auth).length, 0, 'a stale apply audits nothing');
  });
});

test('the apply audit row carries requestId and clientIp (the AuditIp row for the same audit id)', async () => {
  await withRoute(async (session, auth) => {
    await withVercelClientIp(async () => {
      const response = await post(await session('owner'), APPLY_BODY, { headers: { 'x-vercel-forwarded-for': CLIENT_IP } });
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

test('an ignored entry is listed by at most 80 characters, so a long pasted name is cut, not echoed whole', async () => {
  await withRoute(async (session, auth) => {
    const longName = 'x'.repeat(100);
    const before = snapshot(auth);
    const response = await post(await session('owner'), { css: `.cms-core { --${longName}: #101010 }` });
    const body = (await response.json()) as { ignored: string[]; ignoredCount: number };

    assert.equal(response.status, 200);
    assert.equal(body.ignoredCount, 1);
    assert.deepEqual(body.ignored, ['x'.repeat(80)]);
    assert.equal(snapshot(auth), before, 'nothing written after this request');
  });
});

test('a body the schema refuses is 422 for every signed-in actor, before any token read or write', async () => {
  const refused: unknown[] = [
    {},
    { css: 1 },
    { ...PREVIEW_BODY, scope: 'shared' },
    { ...PREVIEW_BODY, apply: { expectedRevision: 3, extra: 1 } },
    { css: PASTE, apply: { expectedRevision: -1 } },
    { css: PASTE, apply: { expectedRevision: 1.5 } },
    { css: PASTE, apply: { expectedRevision: '3' } },
    { css: PASTE, apply: { expectedRevision: null } },
    { css: PASTE, apply: { expectedRevision: REVISION_MAX + 1 } },
    { css: PASTE, apply: true },
    { css: PASTE, apply: null },
    { css: PASTE, apply: {} },
    { css: 'x'.repeat(60001) },
  ];
  await withRoute(async (session, auth) => {
    for (const body of refused) {
      const texts: string[] = [];
      for (const actor of ['unassigned', 'editor', 'owner'] as const) {
        world = freshWorld();
        const before = snapshot(auth);
        const response = await post(await session(actor), body);
        assert.equal(response.status, 422, `${JSON.stringify(body).slice(0, 120)} as ${actor}`);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        texts.push(await response.text());
        assert.equal(world.reads, 0, 'the body is refused before the service reads a token row');
        assert.equal(world.writes, 0);
        assert.equal(snapshot(auth), before, 'nothing written after this request');
      }
      assert.equal(new Set(texts).size, 1, `one answer for every actor: ${JSON.stringify(body).slice(0, 120)}`);
    }
  });
});

test('a css of exactly 60000 characters is accepted at the limit (60001 is 422, in the refused rows above)', async () => {
  await withRoute(async (session) => {
    // The parser strips comments, so padding inside one keeps the body at the limit and writes nothing.
    const padding = `/*${'x'.repeat(59996)}*/`;
    assert.equal(padding.length, 60000);
    const response = await post(await session('owner'), { css: padding });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      scope: 'shared',
      revision: 3,
      accepted: [],
      acceptedCount: 0,
      ignored: [],
      ignoredCount: 0,
    });
    assert.equal(world.writes, 0);
  });
});

test('an assigned editor and a member with no assignment both get 403 for a valid body, and neither reads or writes', async () => {
  // draft.edit.shared is 403 for any non-owner (the matrix pins it), so the route answers before the service runs.
  await withRoute(async (session, auth) => {
    for (const actor of ['editor', 'unassigned'] as const) {
      for (const body of [PREVIEW_BODY, APPLY_BODY]) {
        const before = snapshot(auth);
        const response = await post(await session(actor), body);
        assert.equal(response.status, 403, actor);
        assert.deepEqual(await response.json(), { error: { code: 'FORBIDDEN' } });
        assert.equal(world.writes, 0);
        assert.equal(world.reads, 0);
        assert.equal(snapshot(auth), before, 'nothing written after this request');
      }
    }
  });
});

test('a missing CSRF token is 403 CSRF_INVALID and writes nothing', async () => {
  await withRoute(async (session) => {
    const response = await post(await session('owner'), APPLY_BODY, { omitCsrf: true });
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: { code: 'CSRF_INVALID' } });
    assert.equal(world.writes, 0);
  });
});

test('a cross-origin write is 403 and writes nothing', async () => {
  await withRoute(async (session) => {
    const response = await post(await session('owner'), APPLY_BODY, { origin: 'http://attacker.test' });
    assert.equal(response.status, 403);
    assert.equal(world.writes, 0);
  });
});

test('a body over 64 KiB is 413 and writes nothing', async () => {
  await withRoute(async (session) => {
    const response = await post(await session('owner'), undefined, { rawBody: 'x'.repeat(65 * 1024) });
    assert.equal(response.status, 413);
    assert.equal(world.writes, 0);
  });
});

test('the query must be empty: a scope in the query is 422, and the body never carries scope', async () => {
  await withRoute(async (session) => {
    const owner = await session('owner');
    const withQuery = await post(owner, PREVIEW_BODY, { query: '?scope=shared' });
    assert.equal(withQuery.status, 422);
    assert.equal(world.reads, 0);
    assert.equal(world.writes, 0);
  });
});

test('an anonymous request is 401 and writes nothing', async () => {
  await withRoute(async (session) => {
    const response = await post(await session('anonymous'), APPLY_BODY);
    assert.equal(response.status, 401);
    assert.equal(world.writes, 0);
  });
});

test('the declared action is draft.edit.shared, read from the route source', () => {
  // On the shared route draft.edit and draft.edit.shared answer the same for every actor, and the service checks
  // again, so the matrix cannot see a swapped action. This pins the literal in the route file.
  const source = readFileSync(new URL('../app/api/studio/tokens/shared/import/route.ts', import.meta.url), 'utf8');
  assert.deepEqual(source.match(/action: '[^']*'/g), ["action: 'draft.edit.shared'"]);
});
