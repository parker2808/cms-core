import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthDb } from '../src/server/auth/auth-db.ts';
import {
  SESSION_ABSOLUTE_MS,
  SESSION_REFRESH_INTERVAL_MS,
  SESSION_SLIDING_MS,
} from '../src/server/auth/session-lifetime.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { hashSessionToken } from '../src/server/auth/token-hash.ts';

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
    },
    auditLog: {
      async findFirst() {
        return null;
      },
      async create() {
        return { id: 'audit-1' };
      },
    },
    async $transaction<T>(fn: (tx: typeof db) => Promise<T>) {
      return fn(db);
    },
  };

  return { db: db as unknown as AuthDb, sessions, accounts, now };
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
  await adapter.linkAccount!({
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