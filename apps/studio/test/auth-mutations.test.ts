import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthDb } from '../src/server/auth/auth-db.ts';
import { sessionCookieName } from '../src/server/auth/auth-env.ts';
import { invokeStudioAuthHttp } from '../src/server/auth/auth-http.ts';
import {
  SESSION_ABSOLUTE_MS,
  SESSION_REFRESH_INTERVAL_MS,
  SESSION_SLIDING_MS,
} from '../src/server/auth/session-lifetime.ts';
import {
  parseOwnerReset,
  runOwnerRecoveryAndAllowlist,
} from '../src/server/auth/sign-in-policy.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { hashSessionToken } from '../src/server/auth/token-hash.ts';
import { createAuthTestDb, studioTestEnv } from './auth-fixtures.ts';

test('mutation: plain session token must not be stored', async () => {
  const sessions: Array<{ tokenHash: string }> = [];
  const brokenDb = {
    user: {
      async create({ data }: { data: { name: string | null } }) {
        return { id: 'u1', name: data.name, image: null };
      },
      async findUnique() {
        return null;
      },
      async update() {
        throw new Error('n/a');
      },
    },
    account: { async create() { return { id: 'a1' }; }, async findFirst() { return null; } },
    session: {
      async create({ data }: { data: { tokenHash: string } }) {
        sessions.push({ tokenHash: data.tokenHash });
        return { id: 's1', ...data };
      },
      async findUnique() { return null; },
      async update() { return null; },
      async delete() { return { id: 's1' }; },
      async deleteMany() { return { count: 0 }; },
      async findMany() { return []; },
    },
    member: {
      async findUnique() { return { status: 'active' }; },
      async updateMany() { return { count: 0 }; },
      async update() { throw new Error('n/a'); },
      async create() { throw new Error('n/a'); },
      async findMany() { return []; },
    },
    auditLog: {
      async findFirst() { return null; },
      async create() { return { id: 'a1' }; },
    },
    async $transaction<T>(fn: (tx: AuthDb) => Promise<T>) {
      return fn(brokenDb as unknown as AuthDb);
    },
  } as unknown as AuthDb;

  const adapter = createStudioAdapter({ db: brokenDb });
  const plain = 'must-not-hit-db';
  await adapter.createSession!({
    sessionToken: plain,
    userId: 'u1',
    expires: new Date(Date.now() + 1000),
  });
  assert.notEqual(sessions[0]!.tokenHash, plain);
});

test('mutation: getSessionAndUser must hash lookup token', async () => {
  const plain = 'lookup-plain';
  let queried = '';
  const db = {
    session: {
      async findUnique({ where }: { where: { tokenHash: string } }) {
        queried = where.tokenHash;
        return null;
      },
    },
    member: { async findUnique() { return null; } },
  } as unknown as AuthDb;
  const adapter = createStudioAdapter({ db });
  await adapter.getSessionAndUser!(plain);
  assert.equal(queried, hashSessionToken(plain));
});

test('mutation: disabled member denied at sign-in policy', async () => {
  const db = {
    member: {
      async findUnique() {
        return { id: 'm1', githubId: '1', status: 'disabled', role: 'member' };
      },
      async update() { throw new Error('should not update'); },
    },
    async $transaction<T>(fn: (tx: AuthDb) => Promise<T>) {
      return fn(db as unknown as AuthDb);
    },
    session: { async deleteMany() { return { count: 0 }; } },
    auditLog: { async create() { return { id: 'a' }; }, async findFirst() { return null; } },
  } as unknown as AuthDb;
  const decision = await runOwnerRecoveryAndAllowlist(
    db,
    { ownerGithubId: '999', ownerReset: false },
    '1',
    'disabled',
  );
  assert.equal(decision.allowed, false);
});

test('mutation: absolute 30-day cap enforced in adapter', async () => {
  const created = new Date('2026-01-01T00:00:00.000Z');
  const now = new Date(created.getTime() + SESSION_ABSOLUTE_MS + 1);
  const row = {
    id: 's1',
    tokenHash: hashSessionToken('t'),
    userId: 'u1',
    expires: new Date(now.getTime() + SESSION_SLIDING_MS),
    createdAt: created,
    lastSeenAt: created,
    user: { id: 'u1', name: null, image: null },
  };
  const db = {
    session: {
      async findUnique() { return row; },
      async delete() { row.id = 'deleted'; return row; },
    },
    member: { async findUnique() { return { status: 'active' }; } },
  } as unknown as AuthDb;
  const adapter = createStudioAdapter({ db, now: () => now });
  const loaded = await adapter.getSessionAndUser!('t');
  assert.equal(loaded, null);
});

test('mutation: refresh not on every request', async () => {
  const created = new Date('2026-06-01T00:00:00.000Z');
  const current = new Date(created.getTime() + 1000);
  let updates = 0;
  const row = {
    id: 's1',
    tokenHash: hashSessionToken('r'),
    userId: 'u1',
    expires: new Date(created.getTime() + SESSION_SLIDING_MS),
    createdAt: created,
    lastSeenAt: created,
  };
  const db = {
    session: {
      async findUnique() { return { ...row }; },
      async update() {
        updates += 1;
        return row;
      },
    },
    member: { async findUnique() { return { status: 'active' }; } },
  } as unknown as AuthDb;
  const adapter = createStudioAdapter({ db, now: () => current });
  await adapter.updateSession!({ sessionToken: 'r' });
  assert.equal(updates, 0);
  assert.ok(SESSION_REFRESH_INTERVAL_MS > 1000);
});

test('mutation: owner reset not on trim or true', () => {
  assert.equal(parseOwnerReset(' 1 '), false);
  assert.equal(parseOwnerReset('true'), false);
});

test('mutation: getUserByEmail must exist', () => {
  const db = {} as AuthDb;
  const adapter = createStudioAdapter({ db, now: () => new Date() });
  assert.equal(typeof adapter.getUserByEmail, 'function');
});

test('mutation: preview cookie stays __Host-', () => {
  assert.equal(sessionCookieName({ nodeEnv: 'production', studioOrigin: null }), '__Host-studio.session');
});

test('mutation: updateSession must reject disabled members', async () => {
  const row = {
    id: 's1',
    tokenHash: hashSessionToken('live'),
    userId: 'u1',
    expires: new Date(Date.now() + 100_000),
    createdAt: new Date(),
    lastSeenAt: new Date(Date.now() - SESSION_REFRESH_INTERVAL_MS - 1),
  };
  let deleted = false;
  const db = {
    session: {
      async findUnique() {
        return row;
      },
      async delete() {
        deleted = true;
        return row;
      },
      async update() {
        throw new Error('should not refresh disabled member');
      },
    },
    member: { async findUnique() { return { status: 'disabled' }; } },
  } as unknown as AuthDb;
  const adapter = createStudioAdapter({ db, now: () => new Date() });
  const out = await adapter.updateSession!({ sessionToken: 'live' });
  assert.equal(out, null);
  assert.equal(deleted, true);
});

test('mutation: session API response must not echo sessionToken', async () => {
  const db = createAuthTestDb(() => new Date());
  const adapter = createStudioAdapter({ db, now: () => new Date() });
  const user = await adapter.createUser!({
    id: 'pending',
    name: 'm',
    email: '',
    emailVerified: null,
  });
  await db.member.create({
    data: { githubId: '808', login: 'm', role: 'member', status: 'active', userId: user.id },
  });
  const plain = 'mutation-session-token-leak';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(Date.now() + SESSION_SLIDING_MS),
  });
  const res = await invokeStudioAuthHttp(
    new Request('http://127.0.0.1:3000/api/auth/session', {
      headers: { cookie: `${sessionCookieName()}=${plain}` },
    }),
    { env: studioTestEnv({ ownerGithubId: null }), db, now: () => new Date() },
  );
  const text = await res.text();
  assert.ok(!text.includes('"sessionToken"'));
  assert.ok(!text.includes(plain));
});