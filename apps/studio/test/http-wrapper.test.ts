import assert from 'node:assert/strict';
import { test } from 'node:test';

import { z } from 'zod';

import { sessionCookieName } from '../src/server/auth/auth-env.ts';
import { generateCsrfToken, hashCsrfToken } from '../src/server/auth/csrf-token.ts';
import { SESSION_SLIDING_MS } from '../src/server/auth/session-lifetime.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { CSRF_HEADER } from '../src/server/http/csrf-verify.ts';
import { defineRoute } from '../src/server/http/define-route.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';
import { studioRouteInputSchema } from './http-test-helpers.ts';

const BASE = new Date('2026-03-02T00:00:00.000Z');
const ORIGIN = 'http://localhost:3000';

const inputSchema = studioRouteInputSchema(z.object({ ping: z.string().min(1) }).strict());

async function seedOwnerSession(db: ReturnType<typeof createAuthTestDb>) {
  const adapter = createStudioAdapter({ db, now: () => BASE });
  const user = await adapter.createUser!({
    id: 'u',
    name: 'o',
    email: '',
    emailVerified: null,
  });
  await db.member.create({
    data: {
      githubId: '900',
      login: 'owner',
      role: 'owner',
      status: 'active',
      userId: user.id,
    },
  });
  const plain = 'session-plain-token';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(BASE.getTime() + SESSION_SLIDING_MS),
  });
  const csrf = generateCsrfToken();
  const sessionRow = [...db.__sessions.values()][0]!;
  await db.session.update({
    where: { id: sessionRow.id },
    data: { csrfHash: hashCsrfToken(csrf) },
  });
  return { plain, csrf };
}

function asStudioRequest(url: string, init: RequestInit) {
  const request = new Request(url, init);
  const headers = request.headers;
  return Object.assign(request, {
    nextUrl: new URL(request.url),
    cookies: {
      get: (name: string) => {
        const cookieHeader = headers.get('cookie');
        if (!cookieHeader) return undefined;
        for (const part of cookieHeader.split(';')) {
          const trimmed = part.trim();
          if (trimmed.startsWith(`${name}=`)) {
            return { value: trimmed.slice(name.length + 1) };
          }
        }
        return undefined;
      },
    },
  });
}

function postRequest(path: string, body: unknown, cookies: string, csrf: string) {
  return asStudioRequest(new URL(path, ORIGIN).toString(), {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      cookie: cookies,
      [CSRF_HEADER]: csrf,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

test('defineRoute enforces order: 401 without session', async () => {
  const db = createAuthTestDb(() => BASE);
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: ORIGIN },
  );
  const response = await route.POST!(
    postRequest('/api/studio/_test/wrapper', { ping: 'x' }, '', 'bad'),
  );
  assert.equal(response.status, 401);
});

test('defineRoute returns 422 on unknown field', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedOwnerSession(db);
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: ORIGIN, now: () => BASE },
  );
  const cookie = `${sessionCookieName()}=${plain}`;
  const response = await route.POST!(
    asStudioRequest(new URL('/api/studio/_test/wrapper', ORIGIN).toString(), {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        cookie,
        [CSRF_HEADER]: csrf,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ping: 'ok', extra: true }),
    }),
  );
  assert.equal(response.status, 422);
});

test('defineRoute success sets no-store', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedOwnerSession(db);
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async ({ input }) => ({ pong: input.body.ping }),
    },
    { db, studioOrigin: ORIGIN, now: () => BASE },
  );
  const response = await route.POST!(
    postRequest('/api/studio/_test/wrapper', { ping: 'ok' }, `${sessionCookieName()}=${plain}`, csrf),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('defineRoute rejects missing origin', async () => {
  const db = createAuthTestDb(() => BASE);
  const { plain, csrf } = await seedOwnerSession(db);
  const route = defineRoute(
    {
      action: 'settings.manage',
      methods: ['POST'],
      input: inputSchema,
      resolveResource: () => ({}),
      handler: async () => ({ ok: true }),
    },
    { db, studioOrigin: ORIGIN, now: () => BASE },
  );
  const response = await route.POST!(
    asStudioRequest(new URL('/api/studio/_test/wrapper', ORIGIN).toString(), {
      method: 'POST',
      headers: {
        cookie: `${sessionCookieName()}=${plain}`,
        [CSRF_HEADER]: csrf,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ping: 'ok' }),
    }),
  );
  assert.equal(response.status, 403);
});

void studioTestEnv;