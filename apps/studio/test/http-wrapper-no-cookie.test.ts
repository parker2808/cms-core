import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { CSRF_HEADER } from '../src/server/http/csrf-verify.ts';
import { defineAction } from '../src/server/http/define-action.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { actionHeaders, asStudioRequest, HTTP_TEST_ORIGIN, seedSession, sessionCookie, studioRouteInputSchema } from './http-test-helpers.ts';

const BASE = new Date('2026-05-01T00:00:00.000Z');
const routeInput = studioRouteInputSchema(z.object({ ping: z.string() }).strict());
const actionInput = z.object({ ping: z.string() }).strict();
const deps = (db: ReturnType<typeof createAuthTestDb>) => ({ db, studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE, logWrite: () => undefined });
const noCookies = (r: Response) => assert.equal((r.headers.getSetCookie?.() ?? (r.headers.get('set-cookie') ? [r.headers.get('set-cookie')!] : [])).length, 0);
const postRoute = (db: ReturnType<typeof createAuthTestDb>) => defineRoute({ action: 'settings.manage', methods: ['POST'], input: routeInput, resolveResource: () => ({}), handler: async () => ({ ok: true }) }, deps(db));

test('http-wrapper-no-cookie: defineRoute 401 no session has no Set-Cookie (characterization no-store absent)', async () => {
  const row = 'http-wrapper-no-cookie: defineRoute 401 no session has no Set-Cookie (characterization no-store absent)';
  const r = await postRoute(createAuthTestDb(() => BASE)).POST!(asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, { method: 'POST', headers: { origin: HTTP_TEST_ORIGIN }, body: '{}' }));
  assert.equal(r.status, 401, row); noCookies(r); assert.equal(r.headers.get('cache-control'), null, row);
});
test('http-wrapper-no-cookie: defineRoute 503 db_error has no Set-Cookie (characterization no-store absent)', async () => {
  const row = 'http-wrapper-no-cookie: defineRoute 503 db_error has no Set-Cookie (characterization no-store absent)';
  const db = createAuthTestDb(() => BASE); const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const o = db.session.findUnique.bind(db.session);
  (db.session as unknown as { findUnique: () => Promise<never> }).findUnique = async () => {
    throw new Error('db');
  };
  const r = await postRoute(db).POST!(asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, { method: 'POST', headers: { origin: HTTP_TEST_ORIGIN, cookie: sessionCookie(plain), [CSRF_HEADER]: csrf, 'content-type': 'application/json' }, body: '{"ping":"x"}' }));
  db.session.findUnique = o; assert.equal(r.status, 503, row); noCookies(r);
});
test('http-wrapper-no-cookie: defineRoute 403 CSRF invalid write has no Set-Cookie', async () => {
  const row = 'http-wrapper-no-cookie: defineRoute 403 CSRF invalid write has no Set-Cookie';
  const db = createAuthTestDb(() => BASE); const { plain } = await seedSession(db, BASE, 'owner');
  const r = await postRoute(db).POST!(asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, { method: 'POST', headers: actionHeaders(plain, 'x'), body: '{bad' }));
  assert.equal(r.status, 403, row); noCookies(r);
});
test('http-wrapper-no-cookie: defineRoute 403 origin failed write has no Set-Cookie', async () => {
  const row = 'http-wrapper-no-cookie: defineRoute 403 origin failed write has no Set-Cookie';
  const db = createAuthTestDb(() => BASE); const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const r = await postRoute(db).POST!(asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, { method: 'POST', headers: { origin: 'https://evil.example', cookie: actionHeaders(plain, csrf).get('cookie')!, [CSRF_HEADER]: csrf }, body: '{"ping":"x"}' }));
  assert.equal(r.status, 403, row); noCookies(r);
});
test('http-wrapper-no-cookie: defineRoute 200 success has no Set-Cookie', async () => {
  const row = 'http-wrapper-no-cookie: defineRoute 200 success has no Set-Cookie';
  const db = createAuthTestDb(() => BASE); const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const r = await postRoute(db).POST!(asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, { method: 'POST', headers: actionHeaders(plain, csrf, { 'content-type': 'application/json' }), body: '{"ping":"x"}' }));
  assert.equal(r.status, 200, row); noCookies(r);
});
test('http-wrapper-no-cookie: defineAction unauthenticated returns failure result UNAUTHORIZED (same-verdict duplicate http-wrapper-order)', async () => {
  const row = 'http-wrapper-no-cookie: defineAction unauthenticated returns failure result UNAUTHORIZED (same-verdict duplicate http-wrapper-order)';
  const action = defineAction({ action: 'settings.manage', input: actionInput, resolveResource: () => ({}), handler: async () => ({ ok: true }) }, { db: createAuthTestDb(() => BASE), studioOrigin: HTTP_TEST_ORIGIN, now: () => BASE, headersForTest: new Headers({ origin: 'https://evil.example', host: 'localhost:3000' }) });
  const result = (await action('token', { ping: 'x' })) as { ok: boolean; error?: { code: string } };
  assert.equal(result.ok, false, row); assert.equal(result.error?.code, 'UNAUTHORIZED', row);
});