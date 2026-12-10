import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { maybeAppendLoginDenied } from '../src/server/audit/login-denied.ts';
import { sessionCookieName } from '../src/server/auth/auth-env.ts';
import { invokeStudioAuthHttp } from '../src/server/auth/auth-http.ts';
import {
  SESSION_REFRESH_INTERVAL_MS,
  SESSION_SLIDING_MS,
} from '../src/server/auth/session-lifetime.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { buildStudioAuthConfig } from '../src/server/auth/studio-auth-config.ts';
import { hashSessionToken } from '../src/server/auth/token-hash.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';

function assertSessionBodySafe(jsonText: string, plainToken: string) {
  assert.doesNotMatch(jsonText, /"sessionToken"/);
  assert.doesNotMatch(jsonText, /"userId"/);
  assert.doesNotMatch(jsonText, /tokenHash/);
  assert.ok(!jsonText.includes(plainToken));
  assert.ok(!jsonText.includes(hashSessionToken(plainToken)));
}

const BASE = new Date('2026-06-01T12:00:00.000Z');
const realtime = () => new Date();
const ROUTE_PATH = new URL('../app/api/auth/[...nextauth]/route.ts', import.meta.url);
const RUNTIME_PATH = new URL('../src/server/auth/auth-runtime.ts', import.meta.url);

function authRequest(
  request: Request,
  env = studioTestEnv(),
  db = createAuthTestDb(() => BASE),
) {
  return invokeStudioAuthHttp(request, { env, db, now: () => BASE });
}

test('route exports GET and POST only from server/auth', () => {
  const route = readFileSync(ROUTE_PATH, 'utf8');
  assert.match(route, /export const \{ GET, POST \} = handlers/);
  const runtime = readFileSync(RUNTIME_PATH, 'utf8');
  assert.match(runtime, /export const handlers = \{/);
  assert.doesNotMatch(runtime, /export const handlers = \{[^}]*PUT/s);
});

test('GET /api/auth/providers returns 200 with github only (P1-1 getUserByEmail)', async () => {
  const res = await authRequest(new Request('http://127.0.0.1:3000/api/auth/providers'));
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, { id: string }>;
  assert.equal(Object.keys(body).sort().join(','), 'github');
});

test('mutation: adapter without getUserByEmail must be restored for database sessions', () => {
  const db = createAuthTestDb(() => BASE);
  const adapter = createStudioAdapter({ db, now: () => BASE });
  assert.equal(typeof adapter.getUserByEmail, 'function');
});

test('GET /api/auth/session returns member fields for active member', async () => {
  const db = createAuthTestDb(realtime);
  await db.member.create({
    data: {
      githubId: '42',
      login: 'alice',
      role: 'owner',
      status: 'active',
    },
  });
  const member = [...db.__members.values()][0]!;
  const adapter = createStudioAdapter({ db, now: realtime });
  const user = await adapter.createUser!({
    id: 'pending',
    name: 'Alice',
    email: 'skip@example.com',
    emailVerified: null,
  });
  await db.member.update({
    where: { id: member.id },
    data: { userId: user.id },
  });
  const plain = 'session-plain-token-for-test';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(Date.now() + SESSION_SLIDING_MS),
  });
  const res = await authRequest(
    new Request('http://127.0.0.1:3000/api/auth/session', {
      headers: { cookie: `${sessionCookieName()}=${plain}` },
    }),
    studioTestEnv({ ownerGithubId: null }),
    db,
  );
  assert.equal(res.status, 200);
  const jsonText = await res.text();
  assertSessionBodySafe(jsonText, plain);
  const session = JSON.parse(jsonText) as {
    user?: { memberId?: string; role?: string };
  };
  assert.equal(session.user?.memberId, member.id);
  assert.equal(session.user?.role, 'owner');
});

test('GET /api/auth/session never exposes adapter session fields (P1-A)', async () => {
  const db = createAuthTestDb(realtime);
  await db.member.create({
    data: {
      githubId: '44',
      login: 'carol',
      role: 'member',
      status: 'active',
    },
  });
  const member = [...db.__members.values()].find((m) => m.githubId === '44')!;
  const adapter = createStudioAdapter({ db, now: realtime });
  const user = await adapter.createUser!({
    id: 'pending',
    name: 'Carol',
    email: '',
    emailVerified: null,
  });
  await db.member.update({
    where: { id: member.id },
    data: { userId: user.id },
  });
  const plain = 'probe-session-plain-token-value';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(Date.now() + SESSION_SLIDING_MS),
  });
  const res = await authRequest(
    new Request('http://127.0.0.1:3000/api/auth/session', {
      headers: { cookie: `${sessionCookieName()}=${plain}` },
    }),
    studioTestEnv({ ownerGithubId: null }),
    db,
  );
  assert.equal(res.status, 200);
  assertSessionBodySafe(await res.text(), plain);
});

test('session callback returning raw adapter session must fail review guard', async () => {
  const db = createAuthTestDb(() => BASE);
  const config = buildStudioAuthConfig(studioTestEnv(), db, undefined, () => BASE);
  const sessionCb = config.callbacks!.session!;
  const leaked = await sessionCb({
    session: {
      sessionToken: 'valid',
      userId: 'u-1',
      expires: BASE.toISOString(),
      user: { name: 'x', email: '', emailVerified: null },
    },
    user: { id: 'u-1', name: 'x', email: '', emailVerified: null, image: null },
    token: {},
    newSession: undefined,
  } as never);
  assert.equal('sessionToken' in (leaked as object), false);
  assert.equal('userId' in (leaked as object), false);
});

test('session endpoint returns empty for disabled member', async () => {
  const db = createAuthTestDb(realtime);
  const adapter = createStudioAdapter({ db, now: realtime });
  const user = await adapter.createUser!({
    id: 'pending',
    name: 'Bob',
    email: '',
    emailVerified: null,
  });
  await db.member.create({
    data: {
      githubId: '43',
      login: 'bob',
      role: 'member',
      status: 'disabled',
      userId: user.id,
    },
  });
  const plain = 'disabled-member-token';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(Date.now() + SESSION_SLIDING_MS),
  });
  const res = await authRequest(
    new Request('http://127.0.0.1:3000/api/auth/session', {
      headers: { cookie: `${sessionCookieName()}=${plain}` },
    }),
    studioTestEnv({ ownerGithubId: null }),
    db,
  );
  const session = (await res.json()) as { user?: unknown } | null;
  assert.equal(session?.user, undefined);
  assert.equal(db.__sessions.size, 0);
});

test('signIn callback: numeric profile id allowed when member active', async () => {
  const db = createAuthTestDb(() => BASE);
  await db.member.create({
    data: { githubId: '123', login: 'n1', role: 'member', status: 'active' },
  });
  const config = buildStudioAuthConfig(
    studioTestEnv({ ownerGithubId: null }),
    db,
    undefined,
    () => BASE,
  );
  const allowed = await config.callbacks!.signIn!({
    user: { id: 'u1', name: 'n', email: '', emailVerified: null },
    account: { provider: 'github', type: 'oauth', providerAccountId: '123' },
    profile: { id: 123, email: 'a@b.c' },
  } as never);
  assert.equal(allowed, true);
});

test('signIn callback: createUser clears email (P2-R10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const adapter = createStudioAdapter({ db, now: () => BASE });
  const user = await adapter.createUser!({
    id: 'x',
    name: 'n',
    email: 'a@b.c',
    emailVerified: null,
  });
  assert.equal(user.email, '');
});

test('signIn callback cases for github id shape', async () => {
  const db = createAuthTestDb(() => BASE);
  await db.member.create({
    data: { githubId: '12', login: 'trimmed', role: 'member', status: 'active' },
  });
  await db.member.create({
    data: { githubId: '123', login: 'leading', role: 'member', status: 'active' },
  });
  const config = buildStudioAuthConfig(
    studioTestEnv({ ownerGithubId: null }),
    db,
    undefined,
    () => BASE,
  );
  const signIn = config.callbacks!.signIn!.bind(config.callbacks);

  const allowTrim = await signIn({
    profile: { id: ' 12 ' },
    account: { providerAccountId: '12' },
  } as never);
  assert.equal(allowTrim, true);

  const denyLeadingZero = await signIn({
    profile: { id: '0123' },
    account: { providerAccountId: '0123' },
  } as never);
  assert.equal(denyLeadingZero, false);

  const denyBad = await signIn({ profile: { id: 'abc' }, account: {} } as never);
  assert.equal(denyBad, false);

  const denyEmptyOwner = await signIn({
    profile: {},
    account: {},
  } as never);
  assert.equal(denyEmptyOwner, false);
});

test('signIn: disabled and unknown members both fail closed the same way', async () => {
  const db = createAuthTestDb(() => BASE);
  await db.member.create({
    data: { githubId: '501', login: 'off', role: 'member', status: 'disabled' },
  });
  const config = buildStudioAuthConfig(
    studioTestEnv({ ownerGithubId: null }),
    db,
    undefined,
    () => BASE,
  );
  const signIn = config.callbacks!.signIn!.bind(config.callbacks);
  const disabled = await signIn({
    profile: { id: '501' },
    account: { providerAccountId: '501' },
  } as never);
  const unknown = await signIn({
    profile: { id: '502' },
    account: { providerAccountId: '502' },
  } as never);
  assert.equal(disabled, false);
  assert.equal(unknown, false);
  assert.equal(disabled, unknown);
});

test('signIn: empty owner env does not match undefined profile id', async () => {
  const db = createAuthTestDb(() => BASE);
  const config = buildStudioAuthConfig(
    studioTestEnv({ ownerGithubId: null }),
    db,
    undefined,
    () => BASE,
  );
  const allowed = await config.callbacks!.signIn!({
    profile: {},
    account: {},
  } as never);
  assert.equal(allowed, false);
});

test('signIn callback audit throttle and DB failure (fail closed)', async () => {
  const db = createAuthTestDb(() => BASE);
  const config = buildStudioAuthConfig(
    studioTestEnv({ ownerGithubId: null }),
    db,
    undefined,
    () => BASE,
  );
  let auditCreates = 0;
  const originalCreate = db.auditLog.create.bind(db.auditLog);
  db.auditLog.create = (async (args: Parameters<typeof originalCreate>[0]) => {
    auditCreates += 1;
    return originalCreate(args);
  }) as unknown as typeof db.auditLog.create;
  await config.callbacks!.signIn!({
    profile: { id: '777' },
    account: { providerAccountId: '777' },
  } as never);
  await config.callbacks!.signIn!({
    profile: { id: '777' },
    account: { providerAccountId: '777' },
  } as never);
  assert.ok(auditCreates >= 1);

  const failingDb = createAuthTestDb(() => BASE);
  (failingDb.member as unknown as { findUnique: () => Promise<never> }).findUnique =
    async () => {
      throw new Error('db');
    };
  const failConfig = buildStudioAuthConfig(
    studioTestEnv({ ownerGithubId: null }),
    failingDb,
    undefined,
    () => BASE,
  );
  const denied = await failConfig.callbacks!.signIn!({
    profile: { id: '1' },
    account: { providerAccountId: '1' },
  } as never);
  assert.equal(denied, false);
});

test('auth config session strategy and pages (no debug)', () => {
  const db = createAuthTestDb(() => BASE);
  const config = buildStudioAuthConfig(studioTestEnv(), db, undefined, () => BASE);
  assert.equal(config.session?.strategy, 'database');
  assert.equal(config.session?.maxAge, Math.floor(SESSION_SLIDING_MS / 1000));
  assert.equal(config.session?.updateAge, Math.floor(SESSION_REFRESH_INTERVAL_MS / 1000));
  assert.equal(config.basePath, '/api/auth');
  assert.equal(config.trustHost, true);
  assert.equal(config.pages?.signIn, '/login');
  assert.equal(config.pages?.error, '/denied');
  assert.notEqual(config.debug, true);
});

test('maybeAppendLoginDenied respects one row per id per hour', async () => {
  const db = createAuthTestDb(() => BASE);
  const now = new Date('2026-01-01T10:00:00.000Z');
  await maybeAppendLoginDenied(db, '42', now);
  await maybeAppendLoginDenied(db, '42', now);
  const denied = await db.auditLog.findMany({
    where: { action: 'auth.login.denied', targetId: '42' },
    take: 1,
  });
  assert.equal(denied.length, 1);
});