import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hashCsrfToken } from '../src/server/auth/csrf-token.ts';
import { buildCsrfIssueResponse } from '../src/server/http/csrf-issue-response.ts';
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