import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  removeMember,
  RemoveMemberError,
} from '../src/server/auth/member-removal-service.ts';
import { setMemberStatus } from '../src/server/auth/member-status-service.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { createDb } from '../src/server/db/index.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const TIMEOUT_MS = 180_000;

let githubSeq = 9_000_000_000_000;
function nextNumericGithubId(): string {
  githubSeq += 1;
  return String(githubSeq);
}

function createIterationBarrier(parties: number) {
  let arrived = 0;
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return async () => {
    arrived += 1;
    if (arrived >= parties && release) release();
    await gate;
  };
}

test(
  'removeMember race on last two owners never leaves zero active owners (P2-R16)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    const db = createDb({ url: tidbUrl });
    const ownerA = nextNumericGithubId();
    const ownerB = nextNumericGithubId();
    await db.member.create({
      data: { githubId: ownerA, login: 'oa', role: 'owner', status: 'active' },
    });
    await db.member.create({
      data: { githubId: ownerB, login: 'ob', role: 'owner', status: 'active' },
    });
    const rowA = await db.member.findUnique({ where: { githubId: ownerA } });
    const rowB = await db.member.findUnique({ where: { githubId: ownerB } });
    const barrier = createIterationBarrier(2);
    try {
      const results = await Promise.allSettled([
        removeMember(db, rowA!.id, rowB!.id, new Date(), { awaitRaceBarrier: barrier }),
        removeMember(db, rowB!.id, rowA!.id, new Date(), { awaitRaceBarrier: barrier }),
      ]);
      const successes = results.filter((result) => result.status === 'fulfilled');
      assert.equal(successes.length, 1);
      const activeOwners = await integrationPrisma(db).member.count({
        where: { role: 'owner', status: 'active' },
      });
      assert.equal(activeOwners, 1);
      // The loser's actor is the winner's target, which the winner deleted under the lock.
      const rejected = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      assert.equal(rejected.length, 1);
      assert.ok(
        rejected[0]!.reason instanceof RemoveMemberError &&
          rejected[0]!.reason.code === 'forbidden',
      );
    } finally {
      await integrationPrisma(db).member
        .deleteMany({ where: { githubId: { in: [ownerA, ownerB] } } })
        .catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'removeMember rolls back on failure after audit append',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    const db = createDb({ url: tidbUrl });
    const ownerA = nextNumericGithubId();
    const ownerB = nextNumericGithubId();
    const target = nextNumericGithubId();
    await db.member.create({
      data: { githubId: ownerA, login: 'oa', role: 'owner', status: 'active' },
    });
    await db.member.create({
      data: { githubId: ownerB, login: 'ob', role: 'owner', status: 'active' },
    });
    const targetRow = await db.member.create({
      data: { githubId: target, login: 'tgt', role: 'member', status: 'active' },
    });
    const adapter = createStudioAdapter({ db });
    const user = await db.user.create({ data: { name: 't' } });
    await db.member.update({ where: { id: targetRow.id }, data: { userId: user.id } });
    await adapter.createSession!({
      sessionToken: `tok-${target}`,
      userId: user.id,
      expires: new Date(Date.now() + 120_000),
    });
  const actor = await db.member.findUnique({ where: { githubId: ownerA } });
    try {
      await assert.rejects(
        () =>
          removeMember(db, targetRow.id, actor!.id, new Date(), {
            memberStatusFailAfterAuditAppend: async () => {
              throw new Error('injected remove audit failure');
            },
          }),
        /injected remove audit failure/,
      );
      assert.ok(await db.member.findUnique({ where: { id: targetRow.id } }));
      assert.equal(
        await integrationPrisma(db).auditLog.count({
          where: { action: 'member.remove', targetId: targetRow.id },
        }),
        0,
      );
      assert.equal((await db.session.findMany({ where: { userId: user.id } })).length, 1);
    } finally {
      await integrationPrisma(db).member
        .deleteMany({ where: { githubId: { in: [ownerA, ownerB, target] } } })
        .catch(() => undefined);
      await integrationPrisma(db).user.delete({ where: { id: user.id } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'removeMember plain roster read loses last-owner race (lock required)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    let badIterations = 0;
    for (let iteration = 0; iteration < 15; iteration += 1) {
      const db = createDb({ url: tidbUrl });
      const ownerA = nextNumericGithubId();
      const ownerB = nextNumericGithubId();
      await db.member.create({
        data: { githubId: ownerA, login: `loa-${iteration}`, role: 'owner', status: 'active' },
      });
      await db.member.create({
        data: { githubId: ownerB, login: `lob-${iteration}`, role: 'owner', status: 'active' },
      });
      const rowA = await db.member.findUnique({ where: { githubId: ownerA } });
      const rowB = await db.member.findUnique({ where: { githubId: ownerB } });
      const barrier = createIterationBarrier(2);
      try {
        const clientA = createDb({ url: tidbUrl });
        const clientB = createDb({ url: tidbUrl });
        await Promise.allSettled([
          removeMember(clientA, rowB!.id, rowA!.id, new Date(), {
            awaitRaceBarrier: barrier,
            usePlainRosterForTests: true,
          }).finally(() => clientA.$disconnect()),
          removeMember(clientB, rowA!.id, rowB!.id, new Date(), {
            awaitRaceBarrier: barrier,
            usePlainRosterForTests: true,
          }).finally(() => clientB.$disconnect()),
        ]);
        const activeOwners = await integrationPrisma(db).member.count({
          where: { role: 'owner', status: 'active' },
        });
        if (activeOwners < 1) badIterations += 1;
      } finally {
        await integrationPrisma(db).member
          .deleteMany({ where: { githubId: { in: [ownerA, ownerB] } } })
          .catch(() => undefined);
        await db.$disconnect();
      }
    }
    assert.ok(
      badIterations >= 1,
      'plain roster remove race must show at least one unsafe iteration (proves FOR UPDATE lock matters)',
    );
  },
);

test(
  'removeMember vs disableMember race never leaves zero active owners (P2-R16 lock)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    const db = createDb({ url: tidbUrl });
    const ownerA = nextNumericGithubId();
    const ownerB = nextNumericGithubId();
    await db.member.create({
      data: { githubId: ownerA, login: 'race-oa', role: 'owner', status: 'active' },
    });
    await db.member.create({
      data: { githubId: ownerB, login: 'race-ob', role: 'owner', status: 'active' },
    });
    const rowA = await db.member.findUnique({ where: { githubId: ownerA } });
    const rowB = await db.member.findUnique({ where: { githubId: ownerB } });
    const barrier = createIterationBarrier(2);
    try {
      const clientA = createDb({ url: tidbUrl });
      const clientB = createDb({ url: tidbUrl });
      const results = await Promise.allSettled([
        removeMember(clientA, rowB!.id, rowA!.id, new Date(), { awaitRaceBarrier: barrier }).finally(
          () => clientA.$disconnect(),
        ),
        setMemberStatus(clientB, rowA!.id, 'disabled', rowB!.id, new Date(), {
          awaitRaceBarrier: barrier,
        }).finally(() => clientB.$disconnect()),
      ]);
      const activeOwners = await integrationPrisma(db).member.count({
        where: { role: 'owner', status: 'active' },
      });
      assert.equal(activeOwners, 1);
      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      assert.equal(fulfilled.length, 1);
    } finally {
      await integrationPrisma(db).member
        .deleteMany({ where: { githubId: { in: [ownerA, ownerB] } } })
        .catch(() => undefined);
      await db.$disconnect();
    }
  },
);