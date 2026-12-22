import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

import { hashCsrfToken } from '../src/server/auth/csrf-token.ts';
import { buildCsrfIssueResponse } from '../src/server/http/csrf-issue-response.ts';
import {
  csrfRefreshRateLimitKey,
  csrfRejectRateLimitKey,
} from '../src/server/http/csrf-rate-limit.ts';
import {
  RATE_LIMIT_FAILURE_THRESHOLD as LIMIT,
  RATE_LIMIT_WINDOW_MS,
  resetRateLimitMemoryForTests,
} from '../src/server/ratelimit/rate-limit-bucket.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import {
  actionHeaders,
  asStudioRequest,
  csrfCookie,
  HTTP_TEST_ORIGIN,
  seedSession,
  sessionCookie,
} from './http-test-helpers.ts';

const BASE = new Date('2026-03-08T00:00:00.000Z');
const CSRF_URL = `${HTTP_TEST_ORIGIN}/api/studio/session/csrf`;

beforeEach(() => resetRateLimitMemoryForTests());

type Db = ReturnType<typeof createAuthTestDb>;
type Seeded = Awaited<ReturnType<typeof seedSession>>;

const hashOf = (db: Db): string => [...db.__sessions.values()][0]!.csrfHash;

const refresh = (db: Db, s: Seeded, now = BASE, headers = actionHeaders(s.plain, s.csrf)) =>
  buildCsrfIssueResponse(asStudioRequest(CSRF_URL, { method: 'POST', headers }), {
    db,
    now,
    studioOrigin: HTTP_TEST_ORIGIN,
    mode: 'refresh',
  });

const bootstrap = (db: Db, cookie: string) =>
  buildCsrfIssueResponse(
    asStudioRequest(CSRF_URL, { method: 'GET', headers: { origin: HTTP_TEST_ORIGIN, cookie } }),
    { db, now: BASE, studioOrigin: HTTP_TEST_ORIGIN, mode: 'bootstrap' },
  );

async function spend(db: Db, s: Seeded, times: number, now = BASE): Promise<void> {
  for (let i = 0; i < times; i += 1) assert.equal((await refresh(db, s, now)).status, 200);
}

function failBucket(db: Db, op: 'findUnique' | 'upsert'): void {
  (db.rateLimitBucket as unknown as Record<string, unknown>)[op] = async () => {
    throw new Error('rate limit db down');
  };
}

test('CSRF GET bootstrap returns matching cookie without rotating hash', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const row = [...db.__sessions.values()][0]!;
  const before = row.csrfHash;
  const headers = actionHeaders(plain, csrf);
  headers.set('cookie', `${sessionCookie(plain)}; ${csrfCookie(csrf)}`);
  const response = await buildCsrfIssueResponse(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/session/csrf`, {
      method: 'GET',
      headers,
    }),
    { db, now: BASE, studioOrigin: HTTP_TEST_ORIGIN, mode: 'bootstrap' },
  );
  assert.equal(response.status, 200);
  const after = [...db.__sessions.values()][0]!.csrfHash;
  assert.equal(after, before);
});

test('CSRF GET with absent cookie issues once (sign-in hash only in DB)', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain } = await seedSession(db, BASE, 'owner');
  const response = await buildCsrfIssueResponse(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/session/csrf`, {
      method: 'GET',
      headers: {
        cookie: sessionCookie(plain),
        origin: HTTP_TEST_ORIGIN,
      },
    }),
    { db, now: BASE, studioOrigin: HTTP_TEST_ORIGIN, mode: 'bootstrap' },
  );
  assert.equal(response.status, 200);
  const payload = (await response.json()) as { token: string };
  const hash = [...db.__sessions.values()][0]!.csrfHash;
  assert.equal(hash, hashCsrfToken(payload.token));
});

test('CSRF GET cross-origin does not rotate', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const before = [...db.__sessions.values()][0]!.csrfHash;
  const response = await buildCsrfIssueResponse(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/session/csrf`, {
      method: 'GET',
      headers: {
        cookie: `${sessionCookie(plain)}; ${csrfCookie(csrf)}`,
        origin: 'https://evil.example',
      },
    }),
    { db, now: BASE, studioOrigin: HTTP_TEST_ORIGIN, mode: 'bootstrap' },
  );
  assert.equal(response.status, 403);
  assert.equal([...db.__sessions.values()][0]!.csrfHash, before);
});

test('CSRF POST refresh rotates hash once', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedSession(db, BASE, 'owner');
  const before = [...db.__sessions.values()][0]!.csrfHash;
  const response = await buildCsrfIssueResponse(
    asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/session/csrf`, {
      method: 'POST',
      headers: actionHeaders(plain, csrf),
    }),
    { db, now: BASE, studioOrigin: HTTP_TEST_ORIGIN, mode: 'refresh' },
  );
  assert.equal(response.status, 200);
  const after = [...db.__sessions.values()][0]!.csrfHash;
  assert.notEqual(after, before);
});

test('H2a R1: sixth refresh is 429 RATE_LIMITED with no-store, no cookie, no rotation', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  await spend(db, s, LIMIT);
  const before = hashOf(db);
  const r = await refresh(db, s);
  assert.equal(r.status, 429);
  assert.deepEqual(await r.json(), { error: { code: 'RATE_LIMITED' } });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('set-cookie'), null);
  assert.equal(hashOf(db), before);
});

test('H2a R2: GET bootstrap without a cookie shares the refresh budget', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  await spend(db, s, LIMIT);
  assert.equal((await bootstrap(db, sessionCookie(s.plain))).status, 429);
});

test('H2a R3: matching GET, mismatched GET and wrong-Origin POST consume no slot', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  const evil = actionHeaders(s.plain, s.csrf);
  evil.set('origin', 'https://evil.example');
  for (let i = 0; i < 20; i += 1) {
    assert.equal((await bootstrap(db, `${sessionCookie(s.plain)}; ${csrfCookie(s.csrf)}`)).status, 200);
    assert.equal((await bootstrap(db, `${sessionCookie(s.plain)}; ${csrfCookie(`${s.csrf}x`)}`)).status, 403);
    assert.equal((await refresh(db, s, BASE, evil)).status, 403);
  }
  await spend(db, s, LIMIT);
  assert.equal((await refresh(db, s)).status, 429);
});

test('H2a R4: a limited member does not limit another member', async () => {
  const db = createAuthTestDb(() => BASE);
  const a = await seedSession(db, BASE, 'owner');
  const b = await seedSession(db, BASE, 'member');
  await spend(db, a, LIMIT);
  assert.equal((await refresh(db, a)).status, 429);
  assert.equal((await refresh(db, b)).status, 200);
});

test('H2a R5: the next window allows refresh again', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  await spend(db, s, LIMIT);
  assert.equal((await refresh(db, s)).status, 429);
  assert.equal((await refresh(db, s, new Date(BASE.getTime() + RATE_LIMIT_WINDOW_MS))).status, 200);
});

test('H2a R6: 10 concurrent refreshes give exactly 5 x 200 and 5 x 429', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  const results = await Promise.all(Array.from({ length: 10 }, () => refresh(db, s)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 429, 429, 429, 429, 429]);
});

test('H2a R7: a second instance with cleared memory is limited by the stored row', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  await spend(db, s, LIMIT);
  resetRateLimitMemoryForTests();
  assert.equal((await refresh(db, s)).status, 429);
});

test('H2a R8: an expired stored row does not limit', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  const key = csrfRefreshRateLimitKey(s.memberId);
  const windowStart = new Date(BASE.getTime() - RATE_LIMIT_WINDOW_MS);
  await db.rateLimitBucket.upsert({
    where: { key },
    create: { key, windowStart, count: LIMIT },
    update: { windowStart, count: LIMIT },
  });
  assert.equal((await refresh(db, s)).status, 200);
});

test('H2a R9: only the fifth refresh writes the row (count 5), keyed apart from csrf.reject', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  const key = csrfRefreshRateLimitKey(s.memberId);
  for (let i = 1; i < LIMIT; i += 1) {
    await spend(db, s, 1);
    assert.equal(await db.rateLimitBucket.findUnique({ where: { key } }), null);
  }
  await spend(db, s, 1);
  assert.equal((await db.rateLimitBucket.findUnique({ where: { key } }))?.count, LIMIT);
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.notEqual(key, csrfRejectRateLimitKey(s.memberId));
});

test('H2a R10: limiter read throws -> 503 UNAVAILABLE, no-store, no cookie, no rotation', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  const before = hashOf(db);
  failBucket(db, 'findUnique');
  const r = await refresh(db, s);
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), { error: { code: 'UNAVAILABLE' } });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('set-cookie'), null);
  assert.equal(hashOf(db), before);
});

test('H2a R11: limiter upsert throws on the fifth -> 503, no cookie, no rotation', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  await spend(db, s, LIMIT - 1);
  const before = hashOf(db);
  failBucket(db, 'upsert');
  const r = await refresh(db, s);
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('set-cookie'), null);
  assert.equal(hashOf(db), before);
});

test('H2a R12: over the limit the bucket is not touched (429 though it would throw)', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  await spend(db, s, LIMIT);
  failBucket(db, 'findUnique');
  failBucket(db, 'upsert');
  assert.equal((await refresh(db, s)).status, 429);
});

test('H2a R13: five failed reads spend no slot; the next healthy refresh gives 200', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  const bucket = db.rateLimitBucket as unknown as Record<string, unknown>;
  const original = bucket.findUnique;
  failBucket(db, 'findUnique');
  for (let i = 0; i < LIMIT; i += 1) assert.equal((await refresh(db, s)).status, 503);
  bucket.findUnique = original;
  assert.equal((await refresh(db, s)).status, 200);
});

test('H2a R14: missing AUTH_SECRET fails closed with 503 and no rotation', async () => {
  const db = createAuthTestDb(() => BASE);
  const s = await seedSession(db, BASE, 'owner');
  const before = hashOf(db);
  const saved = process.env.AUTH_SECRET;
  delete process.env.AUTH_SECRET;
  try {
    const r = await refresh(db, s);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('cache-control'), 'no-store');
  } finally {
    process.env.AUTH_SECRET = saved;
  }
  assert.equal(hashOf(db), before);
});
