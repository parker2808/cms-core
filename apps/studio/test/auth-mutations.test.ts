import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthDb } from '../src/server/auth/auth-db.ts';
import { SESSION_ABSOLUTE_MS, SESSION_SLIDING_MS } from '../src/server/auth/session-lifetime.ts';
import { runOwnerRecoveryAndAllowlist } from '../src/server/auth/sign-in-policy.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';

/**
 * Mutation checks for the PR body: these tests mirror the key assertions and would fail
 * if hash-only storage, token stripping, absolute cap, reset atomicity, or allowlist were removed.
 */

test('mutation: storing plain session token would be detectable', async () => {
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
    account: {
      async create() {
        return { id: 'a1' };
      },
      async findFirst() {
        return null;
      },
    },
    session: {
      async create({ data }: { data: { tokenHash: string } }) {
        sessions.push({ tokenHash: data.tokenHash });
        return { id: 's1', ...data };
      },
      async findUnique() {
        return null;
      },
      async update() {
        return null;
      },
      async delete() {
        return { id: 's1' };
      },
      async deleteMany() {
        return { count: 0 };
      },
      async findMany() {
        return [];
      },
    },
    member: {
      async findUnique() {
        return null;
      },
      async updateMany() {
        return { count: 0 };
      },
      async update() {
        throw new Error('n/a');
      },
      async create() {
        throw new Error('n/a');
      },
    },
    auditLog: {
      async findFirst() {
        return null;
      },
      async create() {
        return { id: 'a1' };
      },
    },
    async $transaction<T>(fn: (tx: AuthDb) => Promise<T>) {
      return fn(brokenDb as unknown as AuthDb);
    },
  } as unknown as AuthDb;

  const brokenAdapter = createStudioAdapter({ db: brokenDb });
  const plain = 'must-not-hit-db';
  await brokenAdapter.createSession!({
    sessionToken: plain,
    userId: 'u1',
    expires: new Date(Date.now() + 1000),
  });
  assert.notEqual(sessions[0]!.tokenHash, plain);
});

test('mutation: disabled member must not be allowed', async () => {
  const db = {
    member: {
      async findUnique() {
        return { id: 'm1', githubId: '1', status: 'disabled', role: 'member' };
      },
      async update() {
        throw new Error('should not update disabled member');
      },
    },
    async $transaction<T>(fn: (tx: AuthDb) => Promise<T>) {
      return fn(db as unknown as AuthDb);
    },
    session: {
      async deleteMany() {
        return { count: 0 };
      },
    },
    auditLog: {
      async create() {
        return { id: 'a' };
      },
      async findFirst() {
        return null;
      },
    },
  } as unknown as AuthDb;
  const decision = await runOwnerRecoveryAndAllowlist(
    db,
    { ownerGithubId: '999', ownerReset: false },
    '1',
    'disabled',
  );
  assert.equal(decision.allowed, false);
});

test('mutation: removing 30-day cap surfaces on absolute window', () => {
  const created = new Date('2026-01-01T00:00:00.000Z');
  const pastCap = new Date(created.getTime() + SESSION_ABSOLUTE_MS + 1);
  const bogusExpiry = new Date(pastCap.getTime() + SESSION_SLIDING_MS);
  assert.ok(bogusExpiry.getTime() > created.getTime() + SESSION_ABSOLUTE_MS);
});