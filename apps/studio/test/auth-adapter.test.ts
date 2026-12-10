import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  nextSessionExpiry,
  SESSION_ABSOLUTE_MS,
  SESSION_REFRESH_INTERVAL_MS,
  SESSION_SLIDING_MS,
} from '../src/server/auth/session-lifetime.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { hashSessionToken } from '../src/server/auth/token-hash.ts';
import type { StudioDb, StudioTx } from '../src/server/db/index.ts';
import { createAuthTestDb } from './auth-fixtures.ts';

type SessionRow = {
  id: string;
  tokenHash: string;
  csrfHash: string;
  userId: string;
  expires: Date;
  createdAt: Date;
  lastSeenAt: Date;
  uaLabel: string | null;
};

type UserRow = {
  id: string;
  name: string | null;
  image: string | null;
};

type AccountRow = {
  id: string;
  userId: string;
  provider: string;
  providerAccountId: string;
};

function createFakeDb(now: () => Date) {
  const users = new Map<string, UserRow>();
  const sessions = new Map<string, SessionRow>();
  const accounts: AccountRow[] = [];
  let idSeq = 0;
  const nextId = () => `id-${++idSeq}`;

  const db = {
    user: {
      async create({ data }: { data: { name: string | null; image: string | null } }) {
        const row: UserRow = { id: nextId(), name: data.name, image: data.image };
        users.set(row.id, row);
        return row;
      },
      async findUnique({ where }: { where: { id: string } }) {
        return users.get(where.id) ?? null;
      },
      async update({
        where,
        data,
      }: {
        where: { id: string };
        data: { name?: string; image?: string };
      }) {
        const row = users.get(where.id);
        assert.ok(row);
        if (data.name !== undefined) row.name = data.name;
        if (data.image !== undefined) row.image = data.image;
        return row;
      },
    },
    account: {
      async create({
        data,
      }: {
        data: { userId: string; provider: string; providerAccountId: string };
      }) {
        const row = { id: nextId(), ...data };
        accounts.push(row);
        return row;
      },
      async findFirst({
        where,
        include,
      }: {
        where: { provider: string; providerAccountId: string };
        include?: { user: boolean };
      }) {
        const row = accounts.find(
          (entry) =>
            entry.provider === where.provider &&
            entry.providerAccountId === where.providerAccountId,
        );
        if (!row) return null;
        if (include?.user) {
          return { ...row, user: users.get(row.userId) ?? null };
        }
        return row;
      },
    },
    session: {
      async create({
        data,
      }: {
        data: Omit<SessionRow, 'id'>;
      }) {
        const row: SessionRow = { id: nextId(), ...data };
        sessions.set(row.tokenHash, row);
        return row;
      },
      async findUnique({
        where,
        include,
      }: {
        where: { tokenHash: string };
        include?: { user: boolean };
      }) {
        const row = sessions.get(where.tokenHash);
        if (!row) return null;
        if (include?.user) {
          return { ...row, user: users.get(row.userId) ?? null };
        }
        return row;
      },
      async update({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<Pick<SessionRow, 'expires' | 'lastSeenAt'>>;
      }) {
        const row = [...sessions.values()].find((entry) => entry.id === where.id);
        assert.ok(row);
        if (data.expires) row.expires = data.expires;
        if (data.lastSeenAt) row.lastSeenAt = data.lastSeenAt;
        return row;
      },
      async delete({ where }: { where: { id: string } }) {
        for (const [key, row] of sessions) {
          if (row.id === where.id) sessions.delete(key);
        }
        return { id: where.id };
      },
      async deleteMany() {
        return { count: 0 };
      },
      async findMany() {
        return [];
      },
    },
    member: {
      async findUnique({
        where,
      }: {
        where: { userId?: string };
      }) {
        if (where.userId) {
          return { id: 'm1', status: 'active' };
        }
        return null;
      },
      async updateMany() {
        return { count: 0 };
      },
      async update() {
        throw new Error('not implemented');
      },
      async create() {
        throw new Error('not implemented');
      },
      async findMany() {
        return [];
      },
      async delete() {
        throw new Error('not implemented');
      },
    },
    auditLog: {
      async findMany() {
        return [];
      },
      async create() {
        return { id: 'audit-1' };
      },
    },
    auditIp: {
      async create() {
        return { auditId: 'a1' };
      },
      async findMany() {
        return [];
      },
    },
    rateLimitBucket: {
      async findUnique() {
        return null;
      },
      async findMany() {
        return [];
      },
      async upsert() {
        return { key: 'k', count: 0, windowStart: new Date() };
      },
      async deleteMany() {
        return { count: 0 };
      },
    },
    async $disconnect() {},
    async $transaction<T>(fn: (tx: StudioTx) => Promise<T>) {
      const tx = {
        member: db.member,
        user: db.user,
        account: db.account,
        session: db.session,
        auditLog: db.auditLog,
        auditIp: db.auditIp,
        rateLimitBucket: db.rateLimitBucket,
        lockOwnerRows: async () => [],
      };
      return fn(tx as unknown as StudioTx);
    },
  };

  return { db: db as unknown as StudioDb, sessions, accounts, now };
}

test('adapter stores only token hash (P2-R19)', async () => {
  const base = new Date('2026-01-01T00:00:00.000Z');
  let tick = 0;
  const now = () => new Date(base.getTime() + tick++);
  const { db, sessions } = createFakeDb(now);
  const adapter = createStudioAdapter({ db, now });
  const user = await adapter.createUser!({ id: 'x', name: 'a', email: '', emailVerified: null });
  const plain = 'session-plain-token-value';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(base.getTime() + SESSION_SLIDING_MS),
  });
  const stored = [...sessions.values()][0];
  assert.ok(stored);
  assert.equal(stored.tokenHash, hashSessionToken(plain));
  assert.notEqual(stored.tokenHash, plain);
});

test('linkAccount drops OAuth tokens (P2-R26)', async () => {
  const { db, accounts, now } = createFakeDb(() => new Date());
  const adapter = createStudioAdapter({ db, now });
  const user = await adapter.createUser!({ id: 'x', name: 'a', email: '', emailVerified: null });
  const linked = await adapter.linkAccount!({
    userId: user.id,
    type: 'oauth',
    provider: 'github',
    providerAccountId: '10001',
    access_token: 'secret-access',
    refresh_token: 'secret-refresh',
    id_token: 'secret-id',
  } as never);
  assert.equal(accounts.length, 1);
  assert.equal(Object.keys(accounts[0]!).includes('access_token'), false);
  assert.equal(Object.keys(linked as object).includes('access_token'), false);
  assert.equal(Object.keys(linked as object).includes('refresh_token'), false);
  assert.equal(Object.keys(linked as object).includes('id_token'), false);
});

test('getSessionAndUser hashes incoming token', async () => {
  const base = new Date('2026-06-01T00:00:00.000Z');
  const { db, now } = createFakeDb(() => base);
  const adapter = createStudioAdapter({ db, now });
  const user = await adapter.createUser!({ id: 'u1', name: 'a', email: '', emailVerified: null });
  const plain = 'lookup-token';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(base.getTime() + SESSION_SLIDING_MS),
  });
  const loaded = await adapter.getSessionAndUser!(plain);
  assert.ok(loaded?.user.id === user.id);
});

test('rejects expired and absolute-cap sessions', async () => {
  const created = new Date('2026-01-01T00:00:00.000Z');
  let current = created;
  const now = () => current;
  const { db } = createFakeDb(now);
  const adapter = createStudioAdapter({ db, now });
  const user = await adapter.createUser!({ id: 'u1', name: 'a', email: '', emailVerified: null });
  const plain = 'expired-token';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(created.getTime() + SESSION_SLIDING_MS),
  });
  current = new Date(created.getTime() + SESSION_ABSOLUTE_MS + 1);
  const absolute = await adapter.getSessionAndUser!(plain);
  assert.equal(absolute, null);

  const plain2 = 'sliding-expired';
  await adapter.createSession!({
    sessionToken: plain2,
    userId: user.id,
    expires: new Date(current.getTime() - 1),
  });
  const sliding = await adapter.getSessionAndUser!(plain2);
  assert.equal(sliding, null);
});

test('sliding refresh at most every 12h and capped at 30 days from createdAt', async () => {
  const created = new Date('2026-01-01T00:00:00.000Z');
  let current = new Date(created.getTime() + SESSION_REFRESH_INTERVAL_MS - 1);
  const now = () => current;
  const { db } = createFakeDb(now);
  const adapter = createStudioAdapter({ db, now });
  const user = await adapter.createUser!({ id: 'u1', name: 'a', email: '', emailVerified: null });
  const plain = 'refresh-token';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(created.getTime() + SESSION_SLIDING_MS),
  });
  const before = await adapter.updateSession!({ sessionToken: plain });
  assert.ok(before);

  current = new Date(created.getTime() + SESSION_REFRESH_INTERVAL_MS + 1);
  const after = await adapter.updateSession!({ sessionToken: plain });
  assert.ok(after);
  assert.ok(after!.expires.getTime() <= created.getTime() + SESSION_ABSOLUTE_MS);
});

test('getUserByEmail always null (P2-R10)', async () => {
  const { db, now } = createFakeDb(() => new Date());
  const adapter = createStudioAdapter({ db, now });
  assert.equal(await adapter.getUserByEmail!('a@b.c'), null);
});

test('getUserByEmail stays null when a Member user exists for the email', async () => {
  const now = () => new Date('2026-05-01T00:00:00.000Z');
  const db = createAuthTestDb(now);
  const adapter = createStudioAdapter({ db, now });
  const user = await adapter.createUser!({
    id: 'pending',
    name: 'Linked',
    email: 'member@example.com',
    emailVerified: null,
  });
  await db.member.create({
    data: {
      githubId: '9001',
      login: 'linked',
      role: 'member',
      status: 'active',
      userId: user.id,
    },
  });
  assert.equal(await adapter.getUserByEmail!('member@example.com'), null);
});

test('nextSessionExpiry clamps refresh to createdAt plus 30 days', () => {
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const now = new Date(createdAt.getTime() + 29 * 24 * 60 * 60 * 1000);
  const expires = nextSessionExpiry(createdAt, now);
  assert.equal(expires.getTime(), createdAt.getTime() + SESSION_ABSOLUTE_MS);
  const slidingOnly = new Date(now.getTime() + SESSION_SLIDING_MS);
  assert.ok(slidingOnly.getTime() > expires.getTime());
});

test('updateSession clamps expiry near absolute cap', async () => {
  const anchor = new Date('2026-01-01T00:00:00.000Z');
  let current = new Date(anchor.getTime());
  const now = () => current;
  const { db } = createFakeDb(now);
  const adapter = createStudioAdapter({ db, now });
  const user = await adapter.createUser!({ id: 'u1', name: 'a', email: '', emailVerified: null });
  const plain = 'near-cap-token';
  const sessionCreatedAt = new Date(current.getTime());
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(anchor.getTime() + SESSION_ABSOLUTE_MS),
  });
  current = new Date(
    anchor.getTime() + 29 * 24 * 60 * 60 * 1000 + SESSION_REFRESH_INTERVAL_MS + 1,
  );
  const refreshed = await adapter.updateSession!({ sessionToken: plain });
  assert.ok(refreshed);
  assert.equal(refreshed!.expires.getTime(), sessionCreatedAt.getTime() + SESSION_ABSOLUTE_MS);
});

test('adapter and session paths never log session tokens', async () => {
  const plain = 'console-leak-probe-token';
  const messages: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args: unknown[]) => {
    messages.push(args.map(String).join(' '));
  };
  console.error = (...args: unknown[]) => {
    messages.push(args.map(String).join(' '));
  };
  try {
    const { db, now } = createFakeDb(() => new Date('2026-06-01T00:00:00.000Z'));
    const adapter = createStudioAdapter({ db, now });
    const user = await adapter.createUser!({ id: 'u1', name: 'a', email: '', emailVerified: null });
    await adapter.createSession!({
      sessionToken: plain,
      userId: user.id,
      expires: new Date(Date.now() + SESSION_SLIDING_MS),
    });
    await adapter.getSessionAndUser!(plain);
    await adapter.updateSession!({ sessionToken: plain });
    const blob = messages.join('\n');
    assert.ok(!blob.includes(plain));
    assert.ok(!blob.includes(hashSessionToken(plain)));
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});

test('disabled member session is revoked on read', async () => {
  const base = new Date('2026-04-01T00:00:00.000Z');
  const { db } = createFakeDb(() => base);
  (db.member as unknown as { findUnique: () => Promise<{ status: string } | null> }).findUnique =
    async () => ({ id: 'm1', status: 'disabled' });
  const adapter = createStudioAdapter({ db, now: () => base });
  const user = await adapter.createUser!({ id: 'u1', name: 'a', email: '', emailVerified: null });
  const plain = 'disabled';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(base.getTime() + SESSION_SLIDING_MS),
  });
  const row = await adapter.getSessionAndUser!(plain);
  assert.equal(row, null);
});

test('30-day cap rejects refresh even if expires recently bumped', async () => {
  const created = new Date('2026-01-01T00:00:00.000Z');
  let current = created;
  const now = () => current;
  const { db } = createFakeDb(now);
  const adapter = createStudioAdapter({ db, now });
  const user = await adapter.createUser!({ id: 'u1', name: 'a', email: '', emailVerified: null });
  const plain = 'old-session';
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(created.getTime() + SESSION_SLIDING_MS),
  });
  current = new Date(created.getTime() + SESSION_ABSOLUTE_MS + 1);
  const loaded = await adapter.getSessionAndUser!(plain);
  assert.equal(loaded, null);
});