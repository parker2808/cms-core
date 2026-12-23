import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  disableMember,
  MemberStatusError,
  setMemberStatus,
} from '../src/server/auth/member-status-service.ts';
import { cleanupExpiredSessions } from '../src/server/auth/session-service.ts';
import { runOwnerRecoveryAndAllowlist } from '../src/server/auth/sign-in-policy.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { hashSessionToken } from '../src/server/auth/token-hash.ts';
import { createDb, getSessionMaintenanceDb } from '../src/server/db/index.ts';
import { getAuditIntegrationCleanupDb } from './studio-db-test-handles.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';
import { probeTiDbTransactionDiagnostics } from './tidb-integration-probes.ts';

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';

const INTEGRATION_TEST_TIMEOUT_MS = 60_000;
const CONCURRENT_OWNER_TEST_TIMEOUT_MS = 180_000;

function createIterationBarrier(parties: number) {
  let arrived = 0;
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return async () => {
    arrived += 1;
    if (arrived >= parties && release) {
      release();
    }
    await gate;
  };
}

function isAcceptableOwnerDisableReject(reason: unknown): boolean {
  if (!(reason instanceof Error)) return false;
  if (/last active owner/.test(reason.message)) return true;
  if (/deadlock|write conflict|write-conflict|9007|8028|1213/i.test(reason.message)) {
    return true;
  }
  return false;
}

function isAcceptableOwnerResetReject(reason: unknown): boolean {
  if (!(reason instanceof Error)) return false;
  if (/deadlock|write conflict|write-conflict|9007|8028|1213/i.test(reason.message)) {
    return true;
  }
  return false;
}

/** The exact refusal of the actor re-check under the owner lock (S2g PR9). */
function isForbiddenActorRefusal(reason: unknown): boolean {
  return reason instanceof MemberStatusError && reason.code === 'forbidden';
}

/** The exact refusal of the last-owner guard (system path, no actor check). */
function isLastOwnerRefusal(reason: unknown): boolean {
  return reason instanceof MemberStatusError && reason.code === 'last_owner';
}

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

      await integrationPrisma(db).member.delete({ where: { id: member.id } }).catch(() => undefined);
    } finally {
      await db.$disconnect();
    }
  },
);

test(
  'session sweep keeps an unexpired row and a second sweep is empty on TiDB (P2-R25)',
  { timeout: INTEGRATION_TEST_TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for auth integration tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    try {
      const adapter = createStudioAdapter({ db });
      const user = await adapter.createUser!({
        id: 'pending',
        name: 'Sweep Test',
        email: '',
        emailVerified: null,
      });
      const live = await db.session.create({
        data: {
          tokenHash: hashSessionToken(`live-${Date.now()}`),
          csrfHash: '0'.repeat(64),
          userId: user.id,
          expires: new Date(Date.now() + 86_400_000),
          createdAt: new Date(),
          lastSeenAt: new Date(),
        },
      });

      const now = new Date();
      assert.equal(await getSessionMaintenanceDb(db).session.deleteExpired([live.id], now), 0);
      assert.ok(await db.session.findUnique({ where: { id: live.id } }));

      await cleanupExpiredSessions(db, now, 100);
      assert.equal(await cleanupExpiredSessions(db, now, 100), 0);
      assert.ok(await db.session.findUnique({ where: { id: live.id } }));

      await db.session.deleteMany({ where: { id: live.id } });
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
      await integrationPrisma(db).member.deleteMany({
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

      await integrationPrisma(db).member.delete({ where: { id: member.id } }).catch(() => undefined);
      await integrationPrisma(db).user.delete({ where: { id: user.id } }).catch(() => undefined);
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

    const probeDb = createDb({ url: tidbUrl });
    const txnModes = await probeTiDbTransactionDiagnostics(probeDb);
    await probeDb.$disconnect();
    assert.ok(txnModes.tidb_txn_mode, 'tidb txn mode probe');
    assert.equal(
      txnModes.tidb_txn_mode.toLowerCase(),
      'pessimistic',
      'TiDB container must run with @@tidb_txn_mode=pessimistic for FOR UPDATE proofs',
    );
    t.diagnostic(
      `tidb_txn_mode=${txnModes.tidb_txn_mode} transaction_isolation=${txnModes.transaction_isolation}`,
    );

    const ownerIds: string[] = [];
    const userIds: string[] = [];
    try {
      for (let iteration = 0; iteration < 20; iteration += 1) {
        const raceBarrier = createIterationBarrier(2);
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

        const clientA = createDb({ url: tidbUrl });
        const clientB = createDb({ url: tidbUrl });
        const results = await Promise.allSettled([
          disableMember(clientA, ownerB.id, ownerA.id, new Date(), { awaitRaceBarrier: raceBarrier }).finally(
            () => clientA.$disconnect(),
          ),
          disableMember(clientB, ownerA.id, ownerB.id, new Date(), { awaitRaceBarrier: raceBarrier }).finally(
            () => clientB.$disconnect(),
          ),
        ]);
        const activeOwners = await integrationPrisma(db).member.count({
          where: { role: 'owner', status: 'active' },
        });
        const fulfilled = results.filter((result) => result.status === 'fulfilled');
        const rejected = results.filter((result) => result.status === 'rejected');
        assert.equal(
          activeOwners,
          1,
          `iteration ${iteration}: expected exactly one active owner, got ${activeOwners}`,
        );
        assert.equal(
          fulfilled.length,
          1,
          `iteration ${iteration}: expected exactly one successful disable`,
        );
        assert.equal(
          rejected.length,
          1,
          `iteration ${iteration}: expected exactly one rejected disable`,
        );
        const rejectReason =
          rejected[0]!.status === 'rejected' ? rejected[0]!.reason : undefined;
        // The loser's actor is the winner's target, so the actor re-check refuses it first (S2g PR9).
        assert.ok(
          isForbiddenActorRefusal(rejectReason),
          `iteration ${iteration}: expected forbidden, got ${String(rejectReason)}`,
        );

        await integrationPrisma(db).member.deleteMany({
          where: { githubId: { in: [ownerAGithubId, ownerBGithubId] } },
        });
        await integrationPrisma(db).user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
        await db.$disconnect();
      }
    } finally {
      const cleanupDb = createDb({ url: tidbUrl });
      await integrationPrisma(cleanupDb).member.deleteMany({ where: { githubId: { in: ownerIds } } })
        .catch(() => undefined);
      await integrationPrisma(cleanupDb).user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
      await cleanupDb.$disconnect();
    }
  },
);

test(
  'concurrent system disables of the last two owners: one last_owner, one owner stays (S2g PR9)',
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
        const raceBarrier = createIterationBarrier(2);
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
            login: `sa-${iteration}`,
            role: 'owner',
            status: 'active',
            userId: userA.id,
          },
        });
        const ownerB = await db.member.create({
          data: {
            githubId: ownerBGithubId,
            login: `sb-${iteration}`,
            role: 'owner',
            status: 'active',
            userId: userB.id,
          },
        });

        const clientA = createDb({ url: tidbUrl });
        const clientB = createDb({ url: tidbUrl });
        // Null actor (system path): no actor re-check runs, so only the last-owner guard can refuse the second disable.
        const results = await Promise.allSettled([
          disableMember(clientA, ownerB.id, null, new Date(), { awaitRaceBarrier: raceBarrier }).finally(
            () => clientA.$disconnect(),
          ),
          disableMember(clientB, ownerA.id, null, new Date(), { awaitRaceBarrier: raceBarrier }).finally(
            () => clientB.$disconnect(),
          ),
        ]);
        const activeOwners = await integrationPrisma(db).member.count({
          where: { role: 'owner', status: 'active' },
        });
        const fulfilled = results.filter((result) => result.status === 'fulfilled');
        const rejected = results.filter((result) => result.status === 'rejected');
        assert.equal(
          activeOwners,
          1,
          `iteration ${iteration}: expected exactly one active owner, got ${activeOwners}`,
        );
        assert.equal(
          fulfilled.length,
          1,
          `iteration ${iteration}: expected exactly one successful disable`,
        );
        assert.equal(
          rejected.length,
          1,
          `iteration ${iteration}: expected exactly one rejected disable`,
        );
        const rejectReason =
          rejected[0]!.status === 'rejected' ? rejected[0]!.reason : undefined;
        assert.ok(
          isLastOwnerRefusal(rejectReason),
          `iteration ${iteration}: expected last_owner, got ${String(rejectReason)}`,
        );

        await integrationPrisma(db).member.deleteMany({
          where: { githubId: { in: [ownerAGithubId, ownerBGithubId] } },
        });
        await integrationPrisma(db).user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
        await db.$disconnect();
      }
    } finally {
      const cleanupDb = createDb({ url: tidbUrl });
      await integrationPrisma(cleanupDb).member.deleteMany({ where: { githubId: { in: ownerIds } } })
        .catch(() => undefined);
      await integrationPrisma(cleanupDb).user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
      await cleanupDb.$disconnect();
    }
  },
);

test(
  'mutation: plain roster read fails concurrent owner disable race on TiDB (P2-A)',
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
      let badIterations = 0;
      for (let iteration = 0; iteration < 20; iteration += 1) {
        const raceBarrier = createIterationBarrier(2);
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
            login: `moa-${iteration}`,
            role: 'owner',
            status: 'active',
            userId: userA.id,
          },
        });
        const ownerB = await db.member.create({
          data: {
            githubId: ownerBGithubId,
            login: `mob-${iteration}`,
            role: 'owner',
            status: 'active',
            userId: userB.id,
          },
        });

        const clientA = createDb({ url: tidbUrl });
        const clientB = createDb({ url: tidbUrl });
        const results = await Promise.allSettled([
          disableMember(clientA, ownerB.id, ownerA.id, new Date(), {
            awaitRaceBarrier: raceBarrier,
            usePlainRosterForTests: true,
          }).finally(() => clientA.$disconnect()),
          disableMember(clientB, ownerA.id, ownerB.id, new Date(), {
            awaitRaceBarrier: raceBarrier,
            usePlainRosterForTests: true,
          }).finally(() => clientB.$disconnect()),
        ]);
        const activeOwners = await integrationPrisma(db).member.count({
          where: { role: 'owner', status: 'active' },
        });
        const fulfilled = results.filter((result) => result.status === 'fulfilled');
        const rejected = results.filter((result) => result.status === 'rejected');
        const strictPass =
          activeOwners === 1 &&
          fulfilled.length === 1 &&
          rejected.length === 1 &&
          isAcceptableOwnerDisableReject(
            rejected[0]!.status === 'rejected' ? rejected[0]!.reason : undefined,
          );
        if (!strictPass) {
          badIterations += 1;
        }

        await integrationPrisma(db).member.deleteMany({
          where: { githubId: { in: [ownerAGithubId, ownerBGithubId] } },
        });
        await integrationPrisma(db).user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
        await db.$disconnect();
      }
      assert.ok(
        badIterations >= 1,
        `expected at least one failed iteration with plain roster, got ${badIterations}/20 strict passes`,
      );
    } finally {
      const cleanupDb = createDb({ url: tidbUrl });
      await integrationPrisma(cleanupDb).member.deleteMany({ where: { githubId: { in: ownerIds } } })
        .catch(() => undefined);
      await integrationPrisma(cleanupDb).user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
      await cleanupDb.$disconnect();
    }
  },
);

test(
  'owner reset failure after mutations rolls back all changes (P1-a)',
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
    const userA = await db.user.create({ data: { name: 'Owner A' } });
    const ownerA = await db.member.create({
      data: {
        githubId: ownerAGithubId,
        login: 'oa',
        role: 'owner',
        status: 'active',
        userId: userA.id,
      },
    });
    const adapter = createStudioAdapter({ db });
    await adapter.createSession!({
      sessionToken: `peer-${ownerAGithubId}`,
      userId: userA.id,
      expires: new Date(Date.now() + 120_000),
    });

    try {
      await assert.rejects(
        () =>
          runOwnerRecoveryAndAllowlist(
            db,
            { ownerGithubId: ownerBGithubId, ownerReset: true },
            ownerBGithubId,
            'ob',
            new Date(),
            {
              ownerResetFailAfterAuditAppend: async () => {
                throw new Error('injected audit failure');
              },
            },
          ),
        /injected audit failure/,
      );

      const refreshed = await db.member.findUnique({ where: { id: ownerA.id } });
      assert.equal(refreshed?.status, 'active');
      assert.equal(
        (await db.session.findMany({ where: { userId: userA.id } })).length,
        1,
      );
      assert.equal(
        await integrationPrisma(db).auditLog.count({
          where: { action: 'member.owner.reset', targetId: ownerBGithubId },
        }),
        0,
      );
    } finally {
      await integrationPrisma(db).member.deleteMany({ where: { githubId: { in: [ownerAGithubId, ownerBGithubId] } } })
        .catch(() => undefined);
      await integrationPrisma(db).user.deleteMany({ where: { id: userA.id } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'owner reset demotes owner re-enabled at barrier (deterministic interleave)',
  { timeout: INTEGRATION_TEST_TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for auth integration tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    const envGithubId = nextNumericGithubId();
    const ownerAGithubId = nextNumericGithubId();
    const ownerYGithubId = nextNumericGithubId();
    const userEnv = await db.user.create({ data: { name: 'Env' } });
    const userA = await db.user.create({ data: { name: 'A' } });
    const userY = await db.user.create({ data: { name: 'Y' } });
    await db.member.create({
      data: {
        githubId: envGithubId,
        login: 'env',
        role: 'owner',
        status: 'active',
        userId: userEnv.id,
      },
    });
    await db.member.create({
      data: {
        githubId: ownerAGithubId,
        login: 'oa',
        role: 'owner',
        status: 'active',
        userId: userA.id,
      },
    });
    const ownerY = await db.member.create({
      data: {
        githubId: ownerYGithubId,
        login: 'oy',
        role: 'owner',
        status: 'disabled',
        userId: userY.id,
        disabledAt: new Date(),
      },
    });
    const sessionDb = createDb({ url: tidbUrl });
    const adapterApi = createStudioAdapter({ db: sessionDb });
    await adapterApi.createSession!({
      sessionToken: `y-${ownerYGithubId}`,
      userId: userY.id,
      expires: new Date(Date.now() + 120_000),
    });
    await sessionDb.$disconnect();

    const enableClient = createDb({ url: tidbUrl });
    try {
      await runOwnerRecoveryAndAllowlist(
        db,
        { ownerGithubId: envGithubId, ownerReset: true },
        envGithubId,
        'env',
        new Date(),
        {
          ownerResetBarrierSideEffect: async () => {
            await setMemberStatus(enableClient, ownerY.id, 'active', null);
            await enableClient.$disconnect();
          },
        },
      );

      const activeOwners = await integrationPrisma(db).member.count({
        where: { role: 'owner', status: 'active' },
      });
      assert.equal(activeOwners, 1);
      const refreshedY = await db.member.findUnique({ where: { id: ownerY.id } });
      assert.equal(refreshedY?.role, 'member');
      assert.equal(refreshedY?.status, 'disabled');
      assert.equal(
        (await db.session.findMany({ where: { userId: userY.id } })).length,
        0,
      );
      const auditRows = await db.auditLog.findMany({
        where: { action: 'member.owner.reset', targetId: envGithubId },
        orderBy: { at: 'desc' },
        take: 1,
      });
      assert.equal(auditRows.length, 1);
      const auditRow = auditRows[0]!;
      const meta = auditRow.meta as { disabledOwners?: number };
      assert.equal(meta.disabledOwners, 2);
    } finally {
      const auditCleanup = getAuditIntegrationCleanupDb(db);
      await auditCleanup.auditLog
        .deleteMany({ where: { action: 'member.owner.reset' } })
        .catch(() => undefined);
      await integrationPrisma(db).member.deleteMany({ where: { githubId: { in: [envGithubId, ownerAGithubId, ownerYGithubId] } } })
        .catch(() => undefined);
      await integrationPrisma(db).user.deleteMany({ where: { id: { in: [userEnv.id, userA.id, userY.id] } } })
        .catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'owner enable after reset lock cannot resurrect demoted owner (deterministic)',
  { timeout: INTEGRATION_TEST_TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for auth integration tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    const envGithubId = nextNumericGithubId();
    const ownerYGithubId = nextNumericGithubId();
    const userEnv = await db.user.create({ data: { name: 'Env' } });
    const userY = await db.user.create({ data: { name: 'Y' } });
    await db.member.create({
      data: {
        githubId: envGithubId,
        login: 'env',
        role: 'owner',
        status: 'active',
        userId: userEnv.id,
      },
    });
    const ownerY = await db.member.create({
      data: {
        githubId: ownerYGithubId,
        login: 'oy',
        role: 'owner',
        status: 'disabled',
        userId: userY.id,
        disabledAt: new Date(),
      },
    });

    const enableClient = createDb({ url: tidbUrl });
    const resetClient = createDb({ url: tidbUrl });
    let resetLockHeld: (() => void) | undefined;
    const resetLockPromise = new Promise<void>((resolve) => {
      resetLockHeld = resolve;
    });
    let enableReady: (() => void) | undefined;
    const enableReadyPromise = new Promise<void>((resolve) => {
      enableReady = resolve;
    });

    try {
      const enablePromise = setMemberStatus(enableClient, ownerY.id, 'active', null, new Date(), {
        memberStatusBeforeOwnerLock: async () => {
          await resetLockPromise;
          enableReady!();
        },
      }).finally(() => enableClient.$disconnect());

      await Promise.all([
        enablePromise,
        runOwnerRecoveryAndAllowlist(
          resetClient,
          { ownerGithubId: envGithubId, ownerReset: true },
          envGithubId,
          'env',
          new Date(),
          {
            ownerResetAfterOwnerLock: async () => {
              resetLockHeld!();
              await enableReadyPromise;
            },
          },
        ).finally(() => resetClient.$disconnect()),
      ]);

      const refreshedY = await db.member.findUnique({ where: { id: ownerY.id } });
      assert.equal(refreshedY?.role, 'member');
      assert.ok(
        refreshedY?.status === 'disabled' || refreshedY?.status === 'active',
        'enable after demotion must not restore owner role',
      );
      assert.equal(
        await integrationPrisma(db).member.count({ where: { role: 'owner', status: 'active' } }),
        1,
      );
    } finally {
      const auditCleanup = getAuditIntegrationCleanupDb(db);
      await auditCleanup.auditLog
        .deleteMany({ where: { action: 'member.owner.reset' } })
        .catch(() => undefined);
      await integrationPrisma(db).member.deleteMany({ where: { githubId: { in: [envGithubId, ownerYGithubId] } } })
        .catch(() => undefined);
      await integrationPrisma(db).user.deleteMany({ where: { id: { in: [userEnv.id, userY.id] } } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'concurrent env-owner reset vs disable env owner never leaves zero owners (P1-b)',
  { timeout: CONCURRENT_OWNER_TEST_TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for auth integration tests');
      return;
    }

    for (let iteration = 0; iteration < 30; iteration += 1) {
      const raceBarrier = createIterationBarrier(2);
      const db = createDb({ url: tidbUrl });
      const ownerAGithubId = nextNumericGithubId();
      const envOwnerGithubId = nextNumericGithubId();
      const userA = await db.user.create({ data: { name: 'Owner A' } });
      const userB = await db.user.create({ data: { name: 'Env Owner' } });
      const ownerA = await db.member.create({
        data: {
          githubId: ownerAGithubId,
          login: `ra-${iteration}`,
          role: 'owner',
          status: 'active',
          userId: userA.id,
        },
      });
      const envOwner = await db.member.create({
        data: {
          githubId: envOwnerGithubId,
          login: `env-${iteration}`,
          role: 'owner',
          status: 'active',
          userId: userB.id,
        },
      });

      const clientDisable = createDb({ url: tidbUrl });
      const clientReset = createDb({ url: tidbUrl });
      const now = new Date();
      const swapOrder = iteration % 2 === 1;
      const disableCall = () =>
        disableMember(clientDisable, envOwner.id, ownerA.id, now, {
          awaitRaceBarrier: raceBarrier,
        }).finally(() => clientDisable.$disconnect());
      const resetCall = () =>
        runOwnerRecoveryAndAllowlist(
          clientReset,
          { ownerGithubId: envOwnerGithubId, ownerReset: true },
          envOwnerGithubId,
          `env-${iteration}`,
          now,
          { awaitRaceBarrier: raceBarrier },
        ).finally(() => clientReset.$disconnect());

      const results = await Promise.allSettled(
        swapOrder ? [resetCall(), disableCall()] : [disableCall(), resetCall()],
      );

      const activeOwners = await integrationPrisma(db).member.count({
        where: { role: 'owner', status: 'active' },
      });
      const envMember = await db.member.findUnique({ where: { githubId: envOwnerGithubId } });
      const disableIndex = swapOrder ? 1 : 0;
      const resetIndex = swapOrder ? 0 : 1;
      const disableResult = results[disableIndex]!;
      const resetResult = results[resetIndex]!;

      assert.ok(
        activeOwners >= 1,
        `iteration ${iteration}: expected at least one active owner, got ${activeOwners}`,
      );
      assert.ok(
        disableResult.status === 'fulfilled' || disableResult.status === 'rejected',
        `iteration ${iteration}: disable result must be settled`,
      );
      assert.ok(
        resetResult.status === 'fulfilled' || resetResult.status === 'rejected',
        `iteration ${iteration}: reset result must be settled`,
      );
      if (resetResult.status === 'fulfilled') {
        assert.equal(activeOwners, 1, `iteration ${iteration}: reset leaves one active owner`);
        assert.equal(envMember?.role, 'owner', `iteration ${iteration}: env owner role`);
        assert.equal(envMember?.status, 'active', `iteration ${iteration}: env owner status`);
        const peerA = await db.member.findUnique({ where: { githubId: ownerAGithubId } });
        assert.equal(peerA?.status, 'disabled', `iteration ${iteration}: peer owner demoted`);
      }
      if (disableResult.status === 'fulfilled') {
        assert.ok(
          activeOwners >= 1,
          `iteration ${iteration}: disable of env owner must not leave zero owners`,
        );
      }
      if (disableResult.status === 'rejected') {
        // When the disable is refused, the actor was already demoted by the reset (S2g PR9).
        assert.ok(
          isForbiddenActorRefusal(
            disableResult.status === 'rejected' ? disableResult.reason : undefined,
          ),
          `iteration ${iteration}: expected forbidden disable refusal, got ${String(disableResult.reason)}`,
        );
      }
      if (resetResult.status === 'rejected') {
        assert.ok(
          isAcceptableOwnerResetReject(
            resetResult.status === 'rejected' ? resetResult.reason : undefined,
          ),
          `iteration ${iteration}: unexpected reset reject ${String(resetResult.reason)}`,
        );
      }

      void ownerA;
      await integrationPrisma(db).member.deleteMany({
        where: { githubId: { in: [ownerAGithubId, envOwnerGithubId] } },
      });
      await integrationPrisma(db).user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
      await db.$disconnect();
    }
  },
);

test(
  'setMemberStatus failure after audit rolls back disable (P2-R48)',
  { timeout: INTEGRATION_TEST_TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for auth integration tests');
      return;
    }

    const db = createDb({ url: tidbUrl });
    const ownerAGithubId = nextNumericGithubId();
    const targetGithubId = nextNumericGithubId();
    await db.member.create({
      data: { githubId: ownerAGithubId, login: 'oa', role: 'owner', status: 'active' },
    });
    const target = await db.member.create({
      data: { githubId: targetGithubId, login: 'tgt', role: 'member', status: 'active' },
    });
    const adapter = createStudioAdapter({ db });
    const user = await db.user.create({ data: { name: 'Target' } });
    await db.member.update({ where: { id: target.id }, data: { userId: user.id } });
    await adapter.createSession!({
      sessionToken: `tgt-${targetGithubId}`,
      userId: user.id,
      expires: new Date(Date.now() + 120_000),
    });
    const ownerA = await db.member.findUnique({ where: { githubId: ownerAGithubId } });

    try {
      await assert.rejects(
        () =>
          disableMember(db, target.id, ownerA!.id, new Date(), {
            memberStatusFailAfterAuditAppend: async () => {
              throw new Error('injected member audit failure');
            },
          }),
        /injected member audit failure/,
      );

      const refreshed = await db.member.findUnique({ where: { id: target.id } });
      assert.equal(refreshed?.status, 'active');
      assert.equal(
        (await db.session.findMany({ where: { userId: user.id } })).length,
        1,
      );
      assert.equal(
        await integrationPrisma(db).auditLog.count({
          where: { action: 'member.disable', targetId: target.id },
        }),
        0,
      );
    } finally {
      await integrationPrisma(db).member.deleteMany({ where: { githubId: { in: [ownerAGithubId, targetGithubId] } } })
        .catch(() => undefined);
      await integrationPrisma(db).user.delete({ where: { id: user.id } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);