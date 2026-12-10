import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sessionCookieName } from '../src/server/auth/auth-env.ts';
import { invokeStudioAuthHttp } from '../src/server/auth/auth-http.ts';
import { disableMember } from '../src/server/auth/member-status-service.ts';
import { SESSION_SLIDING_MS } from '../src/server/auth/session-lifetime.ts';
import { runOwnerRecoveryAndAllowlist } from '../src/server/auth/sign-in-policy.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { buildStudioAuthConfig } from '../src/server/auth/studio-auth-config.ts';
import { hashSessionToken } from '../src/server/auth/token-hash.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';
import {
  buildSentinels,
  createOutputCapture,
  type SentinelBundle,
} from './auth-output-capture.ts';

const BASE = new Date('2026-06-01T12:00:00.000Z');

const SENTINEL_SESSION = 'r4-sentinel-plain-session-token-do-not-log';
const SENTINEL_ACCESS = 'r4-sentinel-github-access-token-not-real';
const SENTINEL_REFRESH = 'r4-sentinel-github-refresh-token-not-real';
const SENTINEL_ID = 'r4-sentinel-id-token-not-real';
const SENTINEL_AUTH_SECRET = 'SENTINEL_AUTH_SECRET_r4_minimum_32_chars!!';
const SENTINEL_CLIENT_SECRET = 'SENTINEL_GITHUB_CLIENT_SECRET_r4_value!!';

function leakTestEnv(overrides: Parameters<typeof studioTestEnv>[0] = {}) {
  return studioTestEnv({
    authSecret: SENTINEL_AUTH_SECRET,
    githubClientSecret: SENTINEL_CLIENT_SECRET,
    ownerGithubId: '100',
    ownerReset: false,
    ...overrides,
  });
}

function sentinels(sessionToken = SENTINEL_SESSION): SentinelBundle {
  return buildSentinels({
    sessionToken,
    sessionHash: hashSessionToken(sessionToken),
    authSecret: SENTINEL_AUTH_SECRET,
    githubClientSecret: SENTINEL_CLIENT_SECRET,
    githubAccessToken: SENTINEL_ACCESS,
    githubRefreshToken: SENTINEL_REFRESH,
    githubIdToken: SENTINEL_ID,
  });
}

function oauthAccount(githubId: string) {
  return {
    provider: 'github' as const,
    type: 'oauth' as const,
    providerAccountId: githubId,
    access_token: SENTINEL_ACCESS,
    refresh_token: SENTINEL_REFRESH,
    id_token: SENTINEL_ID,
  };
}

test('credential leak guard: signIn deny path', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    const env = leakTestEnv();
    const config = buildStudioAuthConfig(env, db, undefined, () => BASE, {
      logger: capture.logger,
    });
    const signIn = config.callbacks?.signIn;
    assert.equal(typeof signIn, 'function');
    const allowed = await signIn!({
      account: oauthAccount('not-numeric'),
      profile: { id: 'bad', login: 'x' },
      user: { id: 'u1', email: '' },
    } as never);
    assert.equal(allowed, false);
    capture.assertNoSentinelLeak(sentinels());
  } finally {
    capture.restore();
  }
});

test('credential leak guard: signIn allow path', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    await db.member.create({
      data: { githubId: '200', login: 'allowed', role: 'member', status: 'active' },
    });
    const env = leakTestEnv();
    const config = buildStudioAuthConfig(env, db, undefined, () => BASE, {
      logger: capture.logger,
    });
    const signIn = config.callbacks?.signIn;
    const allowed = await signIn!({
      account: oauthAccount('200'),
      profile: { id: '200', login: 'allowed' },
      user: { id: 'u-pending', email: '' },
    } as never);
    assert.equal(allowed, true);
    capture.assertNoSentinelLeak(sentinels());
  } finally {
    capture.restore();
  }
});

test('credential leak guard: signIn owner reset path', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    await db.member.create({
      data: {
        githubId: '888',
        login: 'other-owner',
        role: 'owner',
        status: 'active',
        userId: 'u-other',
      },
    });
    const env = leakTestEnv({ ownerReset: true });
    const config = buildStudioAuthConfig(env, db, undefined, () => BASE, {
      logger: capture.logger,
    });
    const signIn = config.callbacks?.signIn;
    const allowed = await signIn!({
      account: oauthAccount('100'),
      profile: { id: '100', login: 'owner' },
      user: { id: 'u-owner', email: '' },
    } as never);
    assert.equal(allowed, true);
    capture.assertNoSentinelLeak(sentinels());
  } finally {
    capture.restore();
  }
});

test('credential leak guard: session callback and Auth session HTTP', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    const env = leakTestEnv({ ownerGithubId: null });
    await db.member.create({
      data: { githubId: '42', login: 'alice', role: 'owner', status: 'active' },
    });
    const member = [...db.__members.values()][0]!;
    const adapter = createStudioAdapter({ db, now: () => BASE });
    const user = await adapter.createUser!({
      id: 'pending',
      name: 'Alice',
      email: '',
      emailVerified: null,
    });
    await db.member.update({ where: { id: member.id }, data: { userId: user.id } });
    await adapter.createSession!({
      sessionToken: SENTINEL_SESSION,
      userId: user.id,
      expires: new Date(BASE.getTime() + SESSION_SLIDING_MS),
    });
    const config = buildStudioAuthConfig(env, db, undefined, () => BASE, {
      logger: capture.logger,
    });
    const sessionCb = config.callbacks?.session;
    assert.equal(typeof sessionCb, 'function');
    await sessionCb!({
      session: { expires: BASE.toISOString(), user: { name: 'Alice' } },
      user: { id: user.id, name: 'Alice', email: '' },
      token: {},
    } as never);
    capture.assertNoSentinelLeak(sentinels());
    const res = await invokeStudioAuthHttp(
      new Request('http://127.0.0.1:3000/api/auth/session', {
        headers: { cookie: `${sessionCookieName()}=${SENTINEL_SESSION}` },
      }),
      { env, db, now: () => BASE },
    );
    assert.equal(res.status, 200);
    capture.assertNoSentinelLeak(sentinels());
  } finally {
    capture.restore();
  }
});

test('credential leak guard: adapter session and account paths', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    const adapter = createStudioAdapter({ db, now: () => BASE });
    const user = await adapter.createUser!({
      id: 'u1',
      name: 'Test',
      email: '',
      emailVerified: null,
    });
    await adapter.linkAccount!({
      userId: user.id,
      type: 'oauth',
      provider: 'github',
      providerAccountId: '55',
      access_token: SENTINEL_ACCESS,
      refresh_token: SENTINEL_REFRESH,
      id_token: SENTINEL_ID,
    } as never);
    await adapter.createSession!({
      sessionToken: SENTINEL_SESSION,
      userId: user.id,
      expires: new Date(BASE.getTime() + SESSION_SLIDING_MS),
    });
    await adapter.getSessionAndUser!(SENTINEL_SESSION);
    await adapter.updateSession!({ sessionToken: SENTINEL_SESSION });
    await adapter.deleteSession!(SENTINEL_SESSION);
    capture.assertNoSentinelLeak(sentinels());
  } finally {
    capture.restore();
  }
});

test('credential leak guard: signIn denied-by-decision with account', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    await db.member.create({
      data: {
        githubId: '401',
        login: 'blocked',
        role: 'member',
        status: 'disabled',
      },
    });
    const env = leakTestEnv();
    const config = buildStudioAuthConfig(env, db, undefined, () => BASE, {
      logger: capture.logger,
    });
    const signIn = config.callbacks?.signIn;
    const allowed = await signIn!({
      account: oauthAccount('401'),
      profile: { id: '401', login: 'blocked' },
      user: { id: 'u401', email: '' },
    } as never);
    assert.equal(allowed, false);
    capture.assertNoSentinelLeak(sentinels());
  } finally {
    capture.restore();
  }
});

test('credential leak guard: events signIn and signOut', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    await db.member.create({
      data: { githubId: '201', login: 'ev', role: 'member', status: 'active' },
    });
    const env = leakTestEnv();
    const config = buildStudioAuthConfig(env, db, undefined, () => BASE, {
      logger: capture.logger,
    });
    const signInEvent = config.events?.signIn;
    const signOutEvent = config.events?.signOut;
    await signInEvent!({
      user: { id: 'u-ev', name: 'Ev' },
      account: oauthAccount('201'),
    } as never);
    await signOutEvent!({ session: { userId: 'u-ev' } } as never);
    capture.assertNoSentinelLeak(sentinels());
  } finally {
    capture.restore();
  }
});

test('credential leak guard: disableMember path', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    const victim = await db.member.create({
      data: { githubId: '402', login: 'victim', role: 'member', status: 'active' },
    });
    const owner = await db.member.create({
      data: { githubId: '403', login: 'owner', role: 'owner', status: 'active' },
    });
    await disableMember(db, victim.id, owner.id, BASE);
    capture.assertNoSentinelLeak(sentinels());
  } finally {
    capture.restore();
  }
});

test('credential leak guard: auth HTTP route GET providers and POST signin', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    const env = leakTestEnv();
    const getRes = await invokeStudioAuthHttp(
      new Request('http://127.0.0.1:3000/api/auth/providers'),
      { env, db, now: () => BASE, logger: capture.logger },
    );
    assert.equal(getRes.status, 200);
    capture.assertNoSentinelLeak(sentinels());
    const postRes = await invokeStudioAuthHttp(
      new Request('http://127.0.0.1:3000/api/auth/signin/github', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'csrfToken=x',
      }),
      { env, db, now: () => BASE, logger: capture.logger },
    );
    assert.ok(postRes.status >= 300);
    capture.assertNoSentinelLeak(sentinels());
  } finally {
    capture.restore();
  }
});

test('credential leak guard: owner reset transaction', async () => {
  const capture = createOutputCapture();
  capture.install();
  try {
    const db = createAuthTestDb(() => BASE);
    await db.member.create({
      data: {
        githubId: '888',
        login: 'peer',
        role: 'owner',
        status: 'active',
        userId: 'u-peer',
      },
    });
    await runOwnerRecoveryAndAllowlist(
      db,
      { ownerGithubId: '100', ownerReset: true },
      '100',
      'owner',
      BASE,
    );
    capture.assertNoSentinelLeak(sentinels());
  } finally {
    capture.restore();
  }
});