import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { GET, POST } from '../app/api/studio/session/csrf/route.ts';
import { hashCsrfToken } from '../src/server/auth/csrf-token.ts';
import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import { resetRateLimitMemoryForTests } from '../src/server/ratelimit/rate-limit-bucket.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { asStudioRequest, csrfCookie, HTTP_TEST_ORIGIN, seedSession, sessionCookie } from './http-test-helpers.ts';

beforeEach(() => resetRateLimitMemoryForTests());

const DB_URL = 'mysql://studio-csrf-route-entry';
const PROD = 'https://studio.example';
const PROD_HTTPS_LOCALHOST = 'https://localhost';
const PATH = '/api/studio/session/csrf';
const ENV_KEYS = ['DATABASE_URL', 'STUDIO_ORIGIN', 'NODE_ENV'] as const;
type M = 'GET' | 'POST';

const saveEnv = () => Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]])) as Record<string, string | undefined>;
const restoreEnv = (s: Record<string, string | undefined>) => {
  const e = process.env as Record<string, string | undefined>;
  for (const k of ENV_KEYS) {
    if (s[k] === undefined) delete e[k];
    else e[k] = s[k];
  }
};
const setEnv = (nodeEnv: string, origin: string | null, del?: boolean) => {
  const e = process.env as Record<string, string | undefined>;
  e.NODE_ENV = nodeEnv;
  e.DATABASE_URL = DB_URL;
  if (del) delete e.STUDIO_ORIGIN;
  else e.STUDIO_ORIGIN = origin ?? '';
};
const cookiesOf = (r: Response) => (typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : r.headers.get('set-cookie') ? [r.headers.get('set-cookie')!] : []);
const clearLine = (prod: boolean) => `${prod ? '__Host-studio.csrf' : 'studio.csrf'}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${prod ? '; Secure' : ''}`;
const okH = (origin: string, session?: string, csrf?: string, extra: Record<string, string> = {}) => ({ origin, 'sec-fetch-site': 'same-origin', ...extra, ...(session ? { cookie: csrf ? `${session}; ${csrf}` : session } : {}) });
const call = (m: M, origin: string, init: RequestInit) => { const req = asStudioRequest(`${origin}${PATH}`, init); return m === 'GET' ? GET(req as never) : POST(req as never); };
const maxAgeOk = (line: string, t0: number, exp: Date, row: string) => { const n = Number(/Max-Age=(\d+)/.exec(line)?.[1]); const d = Math.floor((exp.getTime() - t0) / 1000); assert.ok(n >= d - 5 && n <= d, row); };
const flags200 = (line: string, row: string, secure: boolean, exp: string) => {
  assert.match(line, /Path=\//, row);
  assert.match(line, /HttpOnly/, row);
  assert.match(line, /SameSite=Lax/, row);
  assert.ok(line.includes(`Expires=${exp}`), row);
  if (secure) assert.match(line, /; Secure$/, row);
  else assert.doesNotMatch(line, /; Secure/, row);
};
const cookieTokenFromLine = (line: string) => decodeURIComponent(line.split('=')[1]!.split(';')[0]!);
const assertErr = async (r: Response, code: string, row: string) => {
  const j = (await r.json()) as { error?: { code?: string } };
  assert.equal(j.error?.code, code, row);
};

async function withCase(nodeEnv: string, origin: string, delOrigin: boolean | undefined, fn: (db: ReturnType<typeof createAuthTestDb>) => Promise<void>) {
  const saved = saveEnv(); const db = createAuthTestDb(() => new Date());
  try { setEnv(nodeEnv, origin, delOrigin); setSharedStudioDbForTests(db, DB_URL); await fn(db); } finally { setSharedStudioDbForTests(undefined); restoreEnv(saved); }
}

test('csrf-route-entry: GET 200 bootstrap issues cookie and token matches hash', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: GET 200 bootstrap issues cookie and token matches hash';
    const now = new Date(); const { plain } = await seedSession(db, now, 'owner'); const t0 = now.getTime();
    const r = await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: okH(HTTP_TEST_ORIGIN, sessionCookie(plain)) });
    const body = (await r.json()) as { token: string }; const line = cookiesOf(r)[0]!; const srow = [...db.__sessions.values()][0]!;
    assert.equal(r.status, 200, row); assert.equal(cookiesOf(r).length, 1, row); assert.equal(r.headers.get('cache-control'), 'no-store', row);
    assert.equal(decodeURIComponent(line.split('=')[1]!.split(';')[0]!), body.token, row); assert.equal(srow.csrfHash, hashCsrfToken(body.token), row);
    flags200(line, row, false, srow.expires.toUTCString()); maxAgeOk(line, t0, srow.expires, row);
  });
});
test('csrf-route-entry: GET 200 matching cookie reuse without session.update', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: GET 200 matching cookie reuse without session.update';
    const now = new Date(); const { plain, csrf } = await seedSession(db, now, 'owner'); const srow = [...db.__sessions.values()][0]!;
    let u = 0;
    const bu = db.session.update.bind(db.session);
    (db.session as unknown as { update: (args: unknown) => Promise<unknown> }).update = async (a) => {
      u += 1;
      return bu(a as never);
    };
    const before = srow.csrfHash; const t0 = Date.now();
    const r = await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: okH(HTTP_TEST_ORIGIN, sessionCookie(plain), csrfCookie(csrf)) });
    const body = (await r.json()) as { token: string }; const line = cookiesOf(r)[0]!;
    assert.equal(r.status, 200, row); assert.equal(u, 0, row); assert.equal(srow.csrfHash, before, row);
    assert.equal(r.headers.get('cache-control'), 'no-store', row); assert.equal(cookieTokenFromLine(line), body.token, row);
    maxAgeOk(line, t0, srow.expires, row);
  });
});
test('csrf-route-entry: GET 403 CSRF_INVALID on mismatching cookie without Set-Cookie', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: GET 403 CSRF_INVALID on mismatching cookie without Set-Cookie';
    const { plain, csrf } = await seedSession(db, new Date(), 'owner');
    const r = await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: okH(HTTP_TEST_ORIGIN, sessionCookie(plain), csrfCookie(`${csrf}x`)) });
    assert.equal(r.status, 403, row); assert.equal(cookiesOf(r).length, 0, row); await assertErr(r, 'CSRF_INVALID', row);
  });
});
test('csrf-route-entry: POST 200 refresh rotates once with matching cookie', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: POST 200 refresh rotates once with matching cookie';
    const { plain, csrf } = await seedSession(db, new Date(), 'owner'); const before = [...db.__sessions.values()][0]!.csrfHash;
    let u = 0;
    const bu = db.session.update.bind(db.session);
    (db.session as unknown as { update: (args: unknown) => Promise<unknown> }).update = async (a) => {
      u += 1;
      return bu(a as never);
    };
    const r = await call('POST', HTTP_TEST_ORIGIN, { method: 'POST', headers: okH(HTTP_TEST_ORIGIN, sessionCookie(plain), csrfCookie(csrf)) });
    const body = (await r.json()) as { token: string }; const after = [...db.__sessions.values()][0]!;
    assert.equal(r.status, 200, row); assert.equal(u, 1, row); assert.notEqual(after.csrfHash, before, row); assert.equal(after.csrfHash, hashCsrfToken(body.token), row);
  });
});
test('csrf-route-entry: POST 200 refresh rotates on mismatching csrf cookie', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: POST 200 refresh rotates on mismatching csrf cookie';
    const { plain, csrf } = await seedSession(db, new Date(), 'owner');
    const r = await call('POST', HTTP_TEST_ORIGIN, { method: 'POST', headers: okH(HTTP_TEST_ORIGIN, sessionCookie(plain), csrfCookie(`${csrf}z`)) });
    assert.equal(r.status, 200, row); assert.equal(cookiesOf(r).length, 1, row);
  });
});
for (const hashCase of ['null', 'empty'] as const) {
  test(`csrf-route-entry: GET 200 rotates when session csrfHash is ${hashCase}`, async () => {
    await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
      const row = `csrf-route-entry: GET 200 rotates when session csrfHash is ${hashCase}`;
      const { plain, csrf } = await seedSession(db, new Date(), 'owner'); const srow = [...db.__sessions.values()][0]!;
      srow.csrfHash = hashCase === 'null' ? (null as unknown as string) : '';
      let u = 0;
      const bu = db.session.update.bind(db.session);
      (db.session as unknown as { update: (args: unknown) => Promise<unknown> }).update = async (a) => {
        u += 1;
        return bu(a as never);
      };
      const r = await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: okH(HTTP_TEST_ORIGIN, sessionCookie(plain), csrfCookie(csrf)) });
      const body = (await r.json()) as { token: string }; const line = cookiesOf(r)[0]!;
      assert.equal(r.status, 200, row); assert.equal(u, 1, row); assert.equal(srow.csrfHash, hashCsrfToken(body.token), row);
      assert.equal(cookieTokenFromLine(line), body.token, row);
    });
  });
}
const authModes = [{ n: 'test', env: 'test', origin: HTTP_TEST_ORIGIN, prod: false }, { n: 'production', env: 'production', origin: PROD, prod: true }] as const;
for (const method of ['GET', 'POST'] as const) for (const auth of ['no_session', 'expired', 'disabled'] as const) for (const mode of authModes) {
  const row = `csrf-route-entry: ${method} 401 ${auth} clear cookie ${mode.n}`;
  test(row, async () => {
    await withCase(mode.env, mode.origin, false, async (db) => {
      let cookie: string | undefined; let sid: string | undefined;
      if (auth !== 'no_session') { const seed = await seedSession(db, new Date(), 'owner'); cookie = sessionCookie(seed.plain); sid = [...db.__sessions.values()][0]!.id;
        if (auth === 'expired') { const srow = [...db.__sessions.values()][0]!; srow.expires = new Date('2020-01-01T00:00:00.000Z'); }
        if (auth === 'disabled') { [...db.__members.values()][0]!.status = 'disabled'; } }
      const r = await call(method, mode.origin, { method, headers: okH(mode.origin, cookie) });
      assert.equal(r.status, 401, row); assert.equal(cookiesOf(r)[0], clearLine(mode.prod), row); await assertErr(r, 'UNAUTHORIZED', row);
      if (auth === 'expired') assert.equal([...db.__sessions.values()].some((x) => x.id === sid), false, `${row} (characterization expired row deleted)`);
    });
  });
}
test('csrf-route-entry: GET 503 session.findUnique throw has no Set-Cookie (characterization no-store absent)', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: GET 503 session.findUnique throw has no Set-Cookie (characterization no-store absent)';
    const { plain } = await seedSession(db, new Date(), 'owner');
    const o = db.session.findUnique.bind(db.session);
    (db.session as unknown as { findUnique: () => Promise<never> }).findUnique = async () => {
      throw new Error('db');
    };
    const r = await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: okH(HTTP_TEST_ORIGIN, sessionCookie(plain)) });
    db.session.findUnique = o;
    assert.equal(r.status, 503, row); assert.equal(cookiesOf(r).length, 0, row); assert.equal(r.headers.get('cache-control'), null, row);
    await assertErr(r, 'UNAVAILABLE', row);
  });
});
test('csrf-route-entry: POST 503 rotateCsrfForSession throw has no Set-Cookie with no-store', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: POST 503 rotateCsrfForSession throw has no Set-Cookie with no-store';
    const { plain } = await seedSession(db, new Date(), 'owner');
    const o = db.session.update.bind(db.session);
    (db.session as unknown as { update: () => Promise<never> }).update = async () => {
      throw new Error('rot');
    };
    const r = await call('POST', HTTP_TEST_ORIGIN, { method: 'POST', headers: okH(HTTP_TEST_ORIGIN, sessionCookie(plain)) });
    db.session.update = o;
    assert.equal(r.status, 503, row); assert.equal(cookiesOf(r).length, 0, row); assert.equal(r.headers.get('cache-control'), 'no-store', row);
    await assertErr(r, 'UNAVAILABLE', row);
  });
});
const originSpecs = [
  { n: 'missing configured origin', del: true, h: (o: string) => okH(o) },
  { n: 'Origin https://evil.example', del: false, h: () => okH('https://evil.example') },
  { n: 'sec-fetch-site cross-site', del: false, h: (o: string) => okH(o, undefined, undefined, { 'sec-fetch-site': 'cross-site' }) },
  { n: 'sec-fetch-site same-site', del: false, h: (o: string) => okH(o, undefined, undefined, { 'sec-fetch-site': 'same-site' }) },
] as const;
for (const method of ['GET', 'POST'] as const) for (const spec of originSpecs) {
  const row = `csrf-route-entry: ${method} 403 origin ${spec.n} no Set-Cookie`;
  test(row, async () => {
    await withCase('test', HTTP_TEST_ORIGIN, spec.del, async (db) => {
      const { plain } = await seedSession(db, new Date(), 'owner');
      const r = await call(method, HTTP_TEST_ORIGIN, { method, headers: { ...spec.h(HTTP_TEST_ORIGIN), cookie: sessionCookie(plain) } });
      assert.equal(r.status, 403, row); assert.equal(cookiesOf(r).length, 0, row); assert.equal(r.headers.get('cache-control'), 'no-store', row);
      await assertErr(r, 'FORBIDDEN', row);
    });
  });
}
test('csrf-route-entry: POST 403 missing Origin header same-origin no Set-Cookie and no rotation', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: POST 403 missing Origin header same-origin no Set-Cookie and no rotation';
    const { plain, csrf } = await seedSession(db, new Date(), 'owner');
    const before = [...db.__sessions.values()][0]!.csrfHash;
    const r = await call('POST', HTTP_TEST_ORIGIN, { method: 'POST', headers: { 'sec-fetch-site': 'same-origin', cookie: `${sessionCookie(plain)}; ${csrfCookie(csrf)}` } });
    assert.equal(r.status, 403, row); assert.equal(cookiesOf(r).length, 0, row);
    assert.equal([...db.__sessions.values()][0]!.csrfHash, before, row);
    await assertErr(r, 'FORBIDDEN', row);
  });
});
for (const path of ['issue', 'matching-reuse'] as const) {
  test(`csrf-route-entry: GET 200 no Origin same-origin ${path} bootstrap`, async () => {
    await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
      const row = `csrf-route-entry: GET 200 no Origin same-origin ${path} bootstrap`;
      const { plain, csrf } = await seedSession(db, new Date(), 'owner'); const before = [...db.__sessions.values()][0]!.csrfHash;
      const cookie = path === 'issue' ? sessionCookie(plain) : `${sessionCookie(plain)}; ${csrfCookie(csrf)}`;
      const r = await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: { 'sec-fetch-site': 'same-origin', cookie } });
      const body = (await r.json()) as { token: string }; const after = [...db.__sessions.values()][0]!.csrfHash;
      assert.equal(r.status, 200, row); assert.equal(cookiesOf(r).length, 1, row); assert.equal(r.headers.get('cache-control'), 'no-store', row);
      assert.equal(cookieTokenFromLine(cookiesOf(r)[0]!), body.token, row);
      if (path === 'issue') assert.equal(after, hashCsrfToken(body.token), row);
      else assert.equal(after, before, row);
    });
  });
}
const GET_NO_ORIGIN_NEG = [
  { n: 'sec-fetch-site absent', h: {} },
  { n: 'sec-fetch-site none', h: { 'sec-fetch-site': 'none' } },
  { n: 'sec-fetch-site same-site', h: { 'sec-fetch-site': 'same-site' } },
  { n: 'sec-fetch-site cross-site', h: { 'sec-fetch-site': 'cross-site' } },
  { n: 'sec-fetch-site Same-Origin', h: { 'sec-fetch-site': 'Same-Origin' } },
] as const;
for (const spec of GET_NO_ORIGIN_NEG) {
  const row = `csrf-route-entry: GET 403 no Origin ${spec.n} no Set-Cookie and no rotation`;
  test(row, async () => {
    await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
      const { plain, csrf } = await seedSession(db, new Date(), 'owner'); const before = [...db.__sessions.values()][0]!.csrfHash;
      const r = await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: { ...spec.h, cookie: `${sessionCookie(plain)}; ${csrfCookie(csrf)}` } });
      assert.equal(r.status, 403, row); assert.equal(cookiesOf(r).length, 0, row);
      assert.equal([...db.__sessions.values()][0]!.csrfHash, before, row);
      await assertErr(r, 'FORBIDDEN', row);
    });
  });
}
test('csrf-route-entry: GET 403 empty-string Origin with same-origin no Set-Cookie and no rotation', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: GET 403 empty-string Origin with same-origin no Set-Cookie and no rotation';
    const { plain, csrf } = await seedSession(db, new Date(), 'owner'); const before = [...db.__sessions.values()][0]!.csrfHash;
    const r = await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: { origin: '', 'sec-fetch-site': 'same-origin', cookie: `${sessionCookie(plain)}; ${csrfCookie(csrf)}` } });
    assert.equal(r.status, 403, row); assert.equal(cookiesOf(r).length, 0, row);
    assert.equal([...db.__sessions.values()][0]!.csrfHash, before, row);
    await assertErr(r, 'FORBIDDEN', row);
  });
});
test('csrf-route-entry: GET 403 no Origin same-origin with configured origin null no Set-Cookie', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, true, async (db) => {
    const row = 'csrf-route-entry: GET 403 no Origin same-origin with configured origin null no Set-Cookie';
    const { plain, csrf } = await seedSession(db, new Date(), 'owner'); const before = [...db.__sessions.values()][0]!.csrfHash;
    const r = await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: { 'sec-fetch-site': 'same-origin', cookie: `${sessionCookie(plain)}; ${csrfCookie(csrf)}` } });
    assert.equal(r.status, 403, row); assert.equal(cookiesOf(r).length, 0, row);
    assert.equal([...db.__sessions.values()][0]!.csrfHash, before, row);
  });
});
test('csrf-route-entry: HEAD 403 no Origin same-origin no Set-Cookie and no rotation (GET-only condition)', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: HEAD 403 no Origin same-origin no Set-Cookie and no rotation (GET-only condition)';
    const { plain, csrf } = await seedSession(db, new Date(), 'owner'); const before = [...db.__sessions.values()][0]!.csrfHash;
    const req = asStudioRequest(`${HTTP_TEST_ORIGIN}${PATH}`, { method: 'HEAD', headers: { 'sec-fetch-site': 'same-origin', cookie: `${sessionCookie(plain)}; ${csrfCookie(csrf)}` } });
    const r = await GET(req as never);
    assert.equal(r.status, 403, row); assert.equal(cookiesOf(r).length, 0, row);
    assert.equal([...db.__sessions.values()][0]!.csrfHash, before, row);
    await assertErr(r, 'FORBIDDEN', row);
  });
});
test('csrf-route-entry: GET 200 production __Host-studio.csrf Secure', async () => {
  await withCase('production', PROD, false, async (db) => {
    const row = 'csrf-route-entry: GET 200 production __Host-studio.csrf Secure';
    const { plain } = await seedSession(db, new Date(), 'owner');
    const line = cookiesOf(await call('GET', PROD, { method: 'GET', headers: okH(PROD, sessionCookie(plain)) }))[0]!;
    assert.match(line, /^__Host-studio\.csrf=/, row); assert.match(line, /; Secure$/, row);
  });
});
test('csrf-route-entry: GET 200 production local origin plain studio.csrf without Secure', async () => {
  await withCase('production', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: GET 200 production local origin plain studio.csrf without Secure';
    const { plain } = await seedSession(db, new Date(), 'owner');
    const line = cookiesOf(await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: okH(HTTP_TEST_ORIGIN, sessionCookie(plain)) }))[0]!;
    assert.match(line, /^studio\.csrf=/, row); assert.doesNotMatch(line, /; Secure/, row);
  });
});
test('csrf-route-entry: GET 200 production https://localhost __Host-studio.csrf Secure', async () => {
  await withCase('production', PROD_HTTPS_LOCALHOST, false, async (db) => {
    const row = 'csrf-route-entry: GET 200 production https://localhost __Host-studio.csrf Secure';
    const { plain } = await seedSession(db, new Date(), 'owner');
    const line = cookiesOf(await call('GET', PROD_HTTPS_LOCALHOST, { method: 'GET', headers: okH(PROD_HTTPS_LOCALHOST, sessionCookie(plain)) }))[0]!;
    assert.match(line, /^__Host-studio\.csrf=/, row); assert.match(line, /; Secure$/, row);
  });
});
for (const path of ['issue', 'matching-reuse'] as const) {
  test(`csrf-route-entry: GET 200 ${path} non-default session expiry Max-Age and Expires`, async () => {
    await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
      const row = `csrf-route-entry: GET 200 ${path} non-default session expiry Max-Age and Expires`;
      const now = new Date(); const { plain, csrf } = await seedSession(db, now, 'owner'); const srow = [...db.__sessions.values()][0]!;
      const custom = new Date(now.getTime() + 3_600_000); await db.session.update({ where: { id: srow.id }, data: { expires: custom } });
      const t0 = Date.now(); const h = path === 'issue' ? okH(HTTP_TEST_ORIGIN, sessionCookie(plain)) : okH(HTTP_TEST_ORIGIN, sessionCookie(plain), csrfCookie(csrf));
      const line = cookiesOf(await call('GET', HTTP_TEST_ORIGIN, { method: 'GET', headers: h }))[0]!;
      maxAgeOk(line, t0, custom, row); assert.ok(line.includes(`Expires=${custom.toUTCString()}`), row);
    });
  });
}
test('csrf-route-entry: POST 200 token cookie value matches body hash', async () => {
  await withCase('test', HTTP_TEST_ORIGIN, false, async (db) => {
    const row = 'csrf-route-entry: POST 200 token cookie value matches body hash';
    const { plain, csrf } = await seedSession(db, new Date(), 'owner');
    const r = await call('POST', HTTP_TEST_ORIGIN, { method: 'POST', headers: okH(HTTP_TEST_ORIGIN, sessionCookie(plain), csrfCookie(csrf)) });
    const body = (await r.json()) as { token: string }; const line = cookiesOf(r)[0]!;
    assert.equal(decodeURIComponent(line.split('=')[1]!.split(';')[0]!), body.token, row);
    assert.equal([...db.__sessions.values()][0]!.csrfHash, hashCsrfToken(body.token), row);
  });
});