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
const routeDeps = (db: ReturnType<typeof createAuthTestDb>, studioOrigin: string | null) => ({ db, studioOrigin, now: () => BASE, logWrite: () => undefined });
const noCookies = (r: Response) => assert.equal((r.headers.getSetCookie?.() ?? (r.headers.get('set-cookie') ? [r.headers.get('set-cookie')!] : [])).length, 0);
const postRoute = (db: ReturnType<typeof createAuthTestDb>, studioOrigin: string | null = HTTP_TEST_ORIGIN) => defineRoute({ action: 'settings.manage', methods: ['POST'], input: routeInput, resolveResource: () => ({}), handler: async () => ({ ok: true }) }, routeDeps(db, studioOrigin));
const assertErr = async (r: Response, code: string, row: string) => {
  const j = (await r.json()) as { error?: { code?: string } };
  assert.equal(j.error?.code, code, row);
};

test('http-wrapper-no-cookie: defineRoute 401 no session has no Set-Cookie (characterization no-store absent)', async () => {
  const row = 'http-wrapper-no-cookie: defineRoute 401 no session has no Set-Cookie (characterization no-store absent)';
  const r = await postRoute(createAuthTestDb(() => BASE)).POST!(asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, { method: 'POST', headers: { origin: HTTP_TEST_ORIGIN }, body: '{}' }));
  assert.equal(r.status, 401, row); noCookies(r); assert.equal(r.headers.get('cache-control'), null, row); await assertErr(r, 'UNAUTHORIZED', row);
});
test('http-wrapper-no-cookie: defineRoute 503 db_error has no Set-Cookie (characterization no-store absent)', async () => {
  const row = 'http-wrapper-no-cookie: defineRoute 503 db_error has no Set-Cookie (characterization no-store absent)';
  const db = createAuthTestDb(() => BASE); const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const o = db.session.findUnique.bind(db.session);
  (db.session as unknown as { findUnique: () => Promise<never> }).findUnique = async () => {
    throw new Error('db');
  };
  const r = await postRoute(db).POST!(asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, { method: 'POST', headers: { origin: HTTP_TEST_ORIGIN, cookie: sessionCookie(plain), [CSRF_HEADER]: csrf, 'content-type': 'application/json' }, body: '{"ping":"x"}' }));
  db.session.findUnique = o; assert.equal(r.status, 503, row); noCookies(r); await assertErr(r, 'UNAVAILABLE', row);
});
test('http-wrapper-no-cookie: defineRoute 403 CSRF invalid write has no Set-Cookie', async () => {
  const row = 'http-wrapper-no-cookie: defineRoute 403 CSRF invalid write has no Set-Cookie';
  const db = createAuthTestDb(() => BASE); const { plain } = await seedSession(db, BASE, 'owner');
  const r = await postRoute(db).POST!(asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, { method: 'POST', headers: actionHeaders(plain, 'x'), body: '{bad' }));
  assert.equal(r.status, 403, row); noCookies(r); await assertErr(r, 'CSRF_INVALID', row);
});
test('http-wrapper-no-cookie: defineRoute 403 origin failed write has no Set-Cookie', async () => {
  const row = 'http-wrapper-no-cookie: defineRoute 403 origin failed write has no Set-Cookie';
  const db = createAuthTestDb(() => BASE); const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const r = await postRoute(db).POST!(asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, { method: 'POST', headers: { origin: 'https://evil.example', cookie: actionHeaders(plain, csrf).get('cookie')!, [CSRF_HEADER]: csrf }, body: '{"ping":"x"}' }));
  assert.equal(r.status, 403, row); noCookies(r); await assertErr(r, 'FORBIDDEN', row);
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
const writeOriginCases = [
  { n: 'missing configured origin', origin: null as string | null, hdr: (p: string, c: string) => ({ origin: HTTP_TEST_ORIGIN, cookie: sessionCookie(p), [CSRF_HEADER]: c, 'content-type': 'application/json' }) },
  { n: 'missing Origin header', origin: HTTP_TEST_ORIGIN, hdr: (p: string, c: string) => ({ cookie: sessionCookie(p), [CSRF_HEADER]: c, 'content-type': 'application/json' }) },
  { n: 'sec-fetch-site cross-site', origin: HTTP_TEST_ORIGIN, hdr: (p: string, c: string) => ({ origin: HTTP_TEST_ORIGIN, 'sec-fetch-site': 'cross-site', cookie: sessionCookie(p), [CSRF_HEADER]: c, 'content-type': 'application/json' }) },
  { n: 'sec-fetch-site same-site', origin: HTTP_TEST_ORIGIN, hdr: (p: string, c: string) => ({ origin: HTTP_TEST_ORIGIN, 'sec-fetch-site': 'same-site', cookie: sessionCookie(p), [CSRF_HEADER]: c, 'content-type': 'application/json' }) },
] as const;
for (const spec of writeOriginCases) {
  test(`http-wrapper-no-cookie: defineRoute write-origin ${spec.n} 403 no Set-Cookie`, async () => {
    const row = `http-wrapper-no-cookie: defineRoute write-origin ${spec.n} 403 no Set-Cookie`;
    const db = createAuthTestDb(() => BASE); const { plain, csrf } = await seedSession(db, BASE, 'owner');
    const r = await postRoute(db, spec.origin).POST!(asStudioRequest(`${HTTP_TEST_ORIGIN}/w`, { method: 'POST', headers: spec.hdr(plain, csrf), body: '{"ping":"x"}' }));
    assert.equal(r.status, 403, row); noCookies(r); await assertErr(r, 'FORBIDDEN', row);
  });
}