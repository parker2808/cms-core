import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { hashCsrfToken } from '../src/server/auth/csrf-token.ts';
import { SESSION_SLIDING_MS } from '../src/server/auth/session-lifetime.ts';
import { buildCsrfIssueResponse } from '../src/server/http/csrf-issue-response.ts';
import { CSRF_HEADER } from '../src/server/http/csrf-verify.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { formatStructuredLogLine } from '../src/server/structured-log.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  HTTP_TEST_ORIGIN,
  seedSession,
  sessionCookie,
  studioRouteInputSchema,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-03T00:00:00.000Z');
const postInput = studioRouteInputSchema(z.object({ ping: z.string().min(1) }).strict());
const getProjectInput = studioRouteInputSchema(
  z.object({}).strict(),
  z.object({ projectId: z.string().min(1) }).strict(),
  z.object({}).strict(),
);

function ownerRoute(db: ReturnType<typeof createAuthTestDb>, logLines: string[] = []) {
  return defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: postInput,
      resolveResource: () => ({}),
      handler: async ({ requestId }) => ({ requestId }),
    },
    {
      db,
      studioOrigin: HTTP_TEST_ORIGIN,
      now: () => BASE,
      logWrite: (input) => logLines.push(formatStructuredLogLine(input)),
    },
  );
}

function projectReadRoute(db: ReturnType<typeof createAuthTestDb>) {
  return defineRoute(
    {
      action: 'project.read',
      methods: ['GET'],
      input: getProjectInput,
      resolveResource: ({ query }) => ({ projectId: query.projectId, scope: 'project' }),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
}

test('403 CSRF missing and wrong token', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const route = ownerRoute(db);
  const missing = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: { origin: HTTP_TEST_ORIGIN, cookie: sessionCookie(plain), 'content-type': 'application/json' },
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(missing.status, 403);
  const body = await missing.json();
  assert.equal(body.error.code, 'CSRF_INVALID');

  const wrong = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, `${csrf}-bad`),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(wrong.status, 403);
});

test('403 CSRF other session token', async () => {
  const db = createAuthTestDb(() => BASE);
  const a = await seedSession(db, BASE, 'owner');
  const b = await seedSession(db, BASE, 'owner');
  const route = ownerRoute(db);
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(a.plain, b.csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(response.status, 403);
});

test('desync then POST refresh restores CSRF (ADR-14)', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const sessionRow = [...db.__sessions.values()][0]!;
  const rotated = 'rotated-csrf-token-value';
  await db.session.update({
    where: { id: sessionRow.id },
    data: { csrfHash: hashCsrfToken(rotated) },
  });
  const route = ownerRoute(db);
  const desync = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(desync.status, 403);

  const refresh = await buildCsrfIssueResponse(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/session/csrf`, {
      method: 'POST',
      headers: actionHeaders(plain, ''),
    }),
    { db, now: BASE, studioOrigin: HTTP_TEST_ORIGIN, mode: 'refresh' },
  );
  assert.equal(refresh.status, 200);
  const payload = (await refresh.json()) as { token: string };
  const retry = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, payload.token),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(retry.status, 200);
});

test('403 member lacks permission; 404 hidden project', async () => {
  const db = createAuthTestDb(() => BASE);
  const member = await seedSession(db, BASE, 'member');
  const route = ownerRoute(db);
  const forbidden = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(member.plain, member.csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(forbidden.status, 403);

  const viewer = await seedSession(db, BASE, 'member', { projects: { 'p-seen': 'viewer' } });
  const readRoute = projectReadRoute(db);
  const hidden = await readRoute.GET!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/p?projectId=p-hidden`, {
      method: 'GET',
      headers: actionHeaders(viewer.plain, viewer.csrf),
    }),
  );
  assert.equal(hidden.status, 404);
});

test('422 validation variants and 405 method', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const route = ownerRoute(db);
  const unknownField = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf),
      body: JSON.stringify({ ping: 'ok', extra: true }),
    }),
  );
  assert.equal(unknownField.status, 422);
  const missing = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf),
      body: JSON.stringify({}),
    }),
  );
  assert.equal(missing.status, 422);
  const wrongType = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf),
      body: JSON.stringify({ ping: 1 }),
    }),
  );
  assert.equal(wrongType.status, 422);

  const member = await seedSession(db, BASE, 'member');
  const underprivilegedUnknown = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(member.plain, member.csrf),
      body: JSON.stringify({ ping: 'x', extra: true }),
    }),
  );
  assert.equal(underprivilegedUnknown.status, 422);

  const method = await route.GET!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'GET',
      headers: actionHeaders(plain, csrf),
    }),
  );
  assert.equal(method.status, 405);
});

test('Origin and Sec-Fetch-Site gates', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const route = ownerRoute(db);
  const mismatch = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: {
        origin: 'http://evil.example',
        cookie: sessionCookie(plain),
        [CSRF_HEADER]: csrf,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(mismatch.status, 403);
  const crossSite = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: {
        origin: HTTP_TEST_ORIGIN,
        'sec-fetch-site': 'cross-site',
        cookie: sessionCookie(plain),
        [CSRF_HEADER]: csrf,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(crossSite.status, 403);
});

test('disabled and expired session are 401', async () => {
  const db = createAuthTestDb(() => BASE);
  const active = await seedSession(db, BASE, 'owner');
  await db.member.update({
    where: { id: active.memberId },
    data: { status: 'disabled' },
  });
  const route = ownerRoute(db);
  const disabled = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(active.plain, active.csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(disabled.status, 401);

  const db2 = createAuthTestDb(() => BASE);
  const exp = await seedSession(db2, BASE, 'owner');
  const row = [...db2.__sessions.values()][0]!;
  await db2.session.update({
    where: { id: row.id },
    data: { expires: new Date(BASE.getTime() - 1) },
  });
  const expired = await ownerRoute(db2).POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(exp.plain, exp.csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  assert.equal(expired.status, 401);
});

test('requestId propagation and log redaction', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const lines: string[] = [];
  const route = ownerRoute(db, lines);
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf, {
        'x-request-id': 'client-rid-abc',
        authorization: 'Bearer sk-sentinel-secret-token-value',
      }),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  const json = (await response.json()) as { requestId: string };
  assert.match(json.requestId, /^[0-9a-f-]{36}$/i);
  assert.notEqual(json.requestId, 'client-rid-abc');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(lines.length > 0);
  assert.ok(!lines.join('').includes('sk-sentinel'));
});

test('handler errors do not leak stack', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: postInput,
      resolveResource: () => ({}),
      handler: async () => {
        throw new Error('sentinel-leak at file.ts:99:99');
      },
    },
    { db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE },
  );
  const response = await route.POST!(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/w`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf),
      body: JSON.stringify({ ping: 'x' }),
    }),
  );
  const text = await response.text();
  assert.ok(!text.includes('file.ts:99'));
  assert.ok(!text.includes('sentinel-leak'));
});

void SESSION_SLIDING_MS;