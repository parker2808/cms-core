import assert from 'node:assert/strict';
import { test } from 'node:test';

import { disableMember } from '../src/server/auth/member-status-service.ts';
import { cleanupExpiredSessions } from '../src/server/auth/session-service.ts';
import { runOwnerRecoveryAndAllowlist } from '../src/server/auth/sign-in-policy.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { hashSessionToken } from '../src/server/auth/token-hash.ts';
import { createDb } from '../src/server/db/index.ts';

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';

const INTEGRATION_TEST_TIMEOUT_MS = 60_000;
const CONCURRENT_OWNER_TEST_TIMEOUT_MS = 180_000;

let githubIdSeq = 0;

/** Numeric GitHub user id style, unique per call, max 20 chars (Member.githubId). */
function nextNumericGithubId(): string {
  githubIdSeq += 1;
  const id = `${Date.now()}${String(githubIdSeq).padStart(2, '0')}`;
  assert.ok(id.length <= 20 && /^\d+$/.test(id), `test githubId invalid: ${id}`);
  return id;
}

test(
  'Auth adapter TiDB round trip (P2-K2 P2-R19)',
  { timeout: INTEGRATION_TEST_TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for auth integration tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    try {
      const githubId = nextNumericGithubId();
      const adapter = createStudioAdapter({ db });
      const user = await adapter.createUser!({
        id: 'pending',
        name: 'Auth Test',
        email: '',
        emailVerified: null,
      });
      const member = await db.member.create({
        data: {
          githubId,
          login: 'auth-integration',
          role: 'member',
          status: 'active',
          userId: user.id,
        },
      });
      await adapter.linkAccount!({
        userId: user.id,
        type: 'oauth',
        provider: 'github',
        providerAccountId: githubId,
      });
      const plain = `token-${Date.now()}`;
      const expires = new Date(Date.now() + 60_000);
      await adapter.createSession!({ sessionToken: plain, userId: user.id, expires });
      const rows = await db.session.findMany({ where: { userId: user.id } });
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.tokenHash, hashSessionToken(plain));
      assert.ok(!rows.some((row) => 'sessionToken' in row));

      const loaded = await adapter.getSessionAndUser!(plain);
      assert.ok(loaded);

      await adapter.deleteSession!(plain);
      const after = await db.session.findMany({ where: { userId: user.id } });
      assert.equal(after.length, 0);

      await db.session.create({
        data: {
          tokenHash: hashSessionToken('expired'),
          csrfHash: '0'.repeat(64),
          userId: user.id,
          expires: new Date(Date.now() - 60_000),
          createdAt: new Date(Date.now() - 60_000),
          lastSeenAt: new Date(Date.now() - 60_000),
        },
      });
      const cleaned = await cleanupExpiredSessions(db, new Date(), 100);
      assert.ok(cleaned >= 1);

      await db.member.delete({ where: { id: member.id } }).catch(() => undefined);
    } finally {
      await db.$disconnect();
    }
  },
);

test(
  'owner reset transaction atomicity on TiDB (P2-R12)',
  { timeout: INTEGRATION_TEST_TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for auth integration tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    const ownerAGithubId = nextNumericGithubId();
    const ownerBGithubId = nextNumericGithubId();
    try {
      const ownerA = await db.member.create({
        data: {
          githubId: ownerAGithubId,
          login: 'owner-a',
          role: 'owner',
          status: 'active',
          userId: `user-${ownerAGithubId}`,
        },
      });

      await runOwnerRecoveryAndAllowlist(
        db,
        { ownerGithubId: ownerBGithubId, ownerReset: true },
        ownerBGithubId,
        'owner-b',
      );
      const refreshed = await db.member.findUnique({ where: { id: ownerA.id } });
      assert.equal(refreshed?.status, 'disabled');
    } finally {
      await db.member
        .deleteMany({
          where: { githubId: { in: [ownerAGithubId, ownerBGithubId] } },
        })
        .catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'disabling member deletes sessions atomically on TiDB (P2-R24)',
  { timeout: INTEGRATION_TEST_TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for auth integration tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    const githubId = nextNumericGithubId();
    try {
      const user = await db.user.create({ data: { name: 'Disable Test' } });
      const member = await db.member.create({
        data: {
          githubId,
          login: 'disable-me',
          role: 'member',
          status: 'active',
          userId: user.id,
        },
      });
      const adapter = createStudioAdapter({ db });
      const plain = `disable-${Date.now()}`;
      await adapter.createSession!({
        sessionToken: plain,
        userId: user.id,
        expires: new Date(Date.now() + 120_000),
      });
      assert.equal(
        (await db.session.findMany({ where: { userId: user.id } })).length,
        1,
      );

      await disableMember(db, member.id, null);
      assert.equal(
        (await db.session.findMany({ where: { userId: user.id } })).length,
        0,
      );
      const refreshed = await db.member.findUnique({ where: { id: member.id } });
      assert.equal(refreshed?.status, 'disabled');

      await db.member.delete({ where: { id: member.id } }).catch(() => undefined);
      await db.user.delete({ where: { id: user.id } }).catch(() => undefined);
    } finally {
      await db.$disconnect();
    }
  },
);

test(
  'concurrent owner disable cannot leave zero active owners (P2-A)',
  { timeout: CONCURRENT_OWNER_TEST_TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for auth integration tests');
      return;
    }

    const ownerIds: string[] = [];
    const userIds: string[] = [];
    try {
      for (let iteration = 0; iteration < 20; iteration += 1) {
        const db = createDb({ url: tidbUrl });
        const ownerAGithubId = nextNumericGithubId();
        const ownerBGithubId = nextNumericGithubId();
        ownerIds.push(ownerAGithubId, ownerBGithubId);
        const userA = await db.user.create({ data: { name: 'Owner A' } });
        const userB = await db.user.create({ data: { name: 'Owner B' } });
        userIds.push(userA.id, userB.id);
        const ownerA = await db.member.create({
          data: {
            githubId: ownerAGithubId,
            login: `oa-${iteration}`,
            role: 'owner',
            status: 'active',
            userId: userA.id,
          },
        });
        const ownerB = await db.member.create({
          data: {
            githubId: ownerBGithubId,
            login: `ob-${iteration}`,
            role: 'owner',
            status: 'active',
            userId: userB.id,
          },
        });

        const disableOnDedicatedClient = (memberId: string, actorId: string) => {
          const client = createDb({ url: tidbUrl });
          return disableMember(client, memberId, actorId).finally(() => client.$disconnect());
        };
        const results = await Promise.allSettled([
          disableOnDedicatedClient(ownerB.id, ownerA.id),
          disableOnDedicatedClient(ownerA.id, ownerB.id),
        ]);
        const activeOwners = await db.member.count({
          where: { role: 'owner', status: 'active' },
        });
        const rejected = results.filter((result) => result.status === 'rejected');
        assert.ok(
          activeOwners >= 1,
          `iteration ${iteration}: active owners ${activeOwners} (${rejected.length} rejected)`,
        );
        assert.ok(
          rejected.length >= 1,
          `iteration ${iteration}: expected at least one rejected concurrent disable`,
        );

        await db.member.deleteMany({
          where: { githubId: { in: [ownerAGithubId, ownerBGithubId] } },
        });
        await db.user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
        await db.$disconnect();
      }
    } finally {
      const cleanupDb = createDb({ url: tidbUrl });
      await cleanupDb.member
        .deleteMany({ where: { githubId: { in: ownerIds } } })
        .catch(() => undefined);
      await cleanupDb.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
      await cleanupDb.$disconnect();
    }
  },
);