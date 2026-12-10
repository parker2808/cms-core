import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { createDb } from '../src/server/db/index.ts';
import {
  copyAuthMutationTree,
  createStudioLintSandbox,
  type StudioSandbox,
} from './auth-temp-sandbox.ts';
import { getAuditIntegrationCleanupDb } from './studio-db-test-handles.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const TIMEOUT_MS = 180_000;

async function importSandboxModule<T>(sandbox: StudioSandbox, relPath: string): Promise<T> {
  const abs = join(sandbox.studioDir, relPath);
  const href = `${pathToFileURL(abs).href}?mut=${Date.now()}`;
  return import(href) as Promise<T>;
}

function mutateSignInAppendNoTx(sandbox: StudioSandbox) {
  const rel = 'src/server/auth/sign-in-policy.ts';
  const abs = join(sandbox.studioDir, rel);
  const source = readFileSync(abs, 'utf8');
  const anchor = `          tx,
        );`;
  if (!source.includes(anchor)) throw new Error('append tx anchor missing');
  writeFileSync(abs, source.replace(anchor, `          undefined,\n        );`));
}

function mutateMemberStatusAppendNoTx(sandbox: StudioSandbox) {
  const rel = 'src/server/auth/member-status-service.ts';
  const abs = join(sandbox.studioDir, rel);
  const source = readFileSync(abs, 'utf8');
  const anchor = `      tx,
    );`;
  if (!source.includes(anchor)) throw new Error('member status append tx anchor missing');
  writeFileSync(abs, source.replace(anchor, `      undefined,\n    );`));
}

function mutateSignInPolicyNoTransaction(sandbox: StudioSandbox) {
  const rel = 'src/server/auth/sign-in-policy.ts';
  const abs = join(sandbox.studioDir, rel);
  const source = readFileSync(abs, 'utf8');
  const anchor = 'await db.$transaction(async (tx: StudioTx) => {';
  const close = '    });\n    return { allowed: true };';
  if (!source.includes(anchor) || !source.includes(close)) {
    throw new Error('transaction anchor missing');
  }
  const noTxOpen = `{
      const tx: StudioTx = {
        member: db.member,
        user: db.user,
        account: db.account,
        session: db.session,
        auditLog: db.auditLog,
        auditIp: db.auditIp,
        rateLimitBucket: db.rateLimitBucket,
        lockOwnerRows: (options) => db.$transaction((inner) => inner.lockOwnerRows(options)),
      };
      /* mutant: no outer transaction */`;
  writeFileSync(
    abs,
    source.replace(anchor, noTxOpen).replace(close, '    }\n    return { allowed: true };'),
  );
}

function mutateSignInPolicyNoResetLock(sandbox: StudioSandbox) {
  const rel = 'src/server/auth/sign-in-policy.ts';
  const abs = join(sandbox.studioDir, rel);
  const source = readFileSync(abs, 'utf8');
  const anchor = `        const lockedOwners = await readLockedOwnerRoleRowsForUpdate(tx, {
          usePlainRosterForTests: testHooks.usePlainRosterForTests,
        });`;
  if (!source.includes(anchor)) throw new Error('reset lock anchor missing');
  const replacement = `        const lockedOwners = await readLockedOwnerRoleRowsForUpdate(tx, {
          usePlainRosterForTests: true,
        }); /* mutant: reset path plain roster */`;
  writeFileSync(abs, source.replace(anchor, replacement));
}

function mutateSignInPolicySkipResetDemotion(sandbox: StudioSandbox) {
  const rel = 'src/server/auth/sign-in-policy.ts';
  const abs = join(sandbox.studioDir, rel);
  const source = readFileSync(abs, 'utf8');
  const anchor = `        if (otherOwners.length > 0) {
          await tx.member.updateMany({
            where: { id: { in: otherOwners.map((row) => row.id) } },
            data: { role: 'member', status: 'disabled', disabledAt: now },
          });
        }`;
  if (!source.includes(anchor)) throw new Error('reset demotion anchor missing');
  writeFileSync(
    abs,
    source.replace(
      anchor,
      `        if (false && otherOwners.length > 0) {\n          await tx.member.updateMany({\n            where: { id: { in: otherOwners.map((row) => row.id) } },\n            data: { role: 'member', status: 'disabled', disabledAt: now },\n          });\n        } /* mutant: skip demotion */`,
    ),
  );
}

function mutateOwnerLockPlainRead(sandbox: StudioSandbox) {
  const rel = 'src/server/auth/owner-active-lock.ts';
  const abs = join(sandbox.studioDir, rel);
  const source = readFileSync(abs, 'utf8');
  const anchor = '  return tx.lockOwnerRows(options);';
  if (!source.includes(anchor)) throw new Error('lock anchor missing');
  const replacement = `  const roster = await tx.member.findMany({
    where: { role: 'owner' },
    select: { id: true, role: true, status: true, userId: true },
  });
  return roster.filter((row) => row.status === 'active');`;
  writeFileSync(abs, source.replace(anchor, replacement));
}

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

test(
  'mutation: setMemberStatus append without tx breaks rollback proof on TiDB',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for owner reset mutation tests');
      return;
    }

    const sandbox = createStudioLintSandbox();
    copyAuthMutationTree(sandbox);
    mutateMemberStatusAppendNoTx(sandbox);
    const { disableMember } = await importSandboxModule<
      typeof import('../src/server/auth/member-status-service.ts')
    >(sandbox, 'src/server/auth/member-status-service.ts');

    const db = createDb({ url: tidbUrl });
    const ownerAGithubId = `${Date.now()}05`.slice(0, 20);
    const targetGithubId = `${Date.now()}06`.slice(0, 20);
    await db.member.create({
      data: { githubId: ownerAGithubId, login: 'oa', role: 'owner', status: 'active' },
    });
    const target = await db.member.create({
      data: { githubId: targetGithubId, login: 'tgt', role: 'member', status: 'active' },
    });
    const ownerA = await db.member.findUnique({ where: { githubId: ownerAGithubId } });

    try {
      await assert.rejects(
        () =>
          disableMember(db, target!.id, ownerA!.id, new Date(), {
            memberStatusFailAfterAuditAppend: async () => {
              throw new Error('injected');
            },
          }),
        /injected/,
      );
      assert.equal(
        await integrationPrisma(db).auditLog.count({ where: { action: 'member.disable', targetId: target!.id } }),
        1,
        'mutant must persist member.disable audit outside rolled-back tx',
      );
    } finally {
      sandbox.cleanup();
      await integrationPrisma(db).member.deleteMany({ where: { githubId: { in: [ownerAGithubId, targetGithubId] } } })
        .catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'mutation: append audit without tx breaks P1-a rollback proof on TiDB',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for owner reset mutation tests');
      return;
    }

    const sandbox = createStudioLintSandbox();
    copyAuthMutationTree(sandbox);
    mutateSignInAppendNoTx(sandbox);
    const { runOwnerRecoveryAndAllowlist } = await importSandboxModule<
      typeof import('../src/server/auth/sign-in-policy.ts')
    >(sandbox, 'src/server/auth/sign-in-policy.ts');

    const db = createDb({ url: tidbUrl });
    const ownerAId = `${Date.now()}03`.slice(0, 20);
    const ownerBId = `${Date.now()}04`.slice(0, 20);
    const userA = await db.user.create({ data: { name: 'A' } });
    const ownerA = await db.member.create({
      data: {
        githubId: ownerAId,
        login: 'a',
        role: 'owner',
        status: 'active',
        userId: userA.id,
      },
    });
    const adapter = createStudioAdapter({ db });
    await adapter.createSession!({
      sessionToken: `s-${ownerAId}`,
      userId: userA.id,
      expires: new Date(Date.now() + 120_000),
    });

    try {
      await assert.rejects(
        () =>
          runOwnerRecoveryAndAllowlist(
            db,
            { ownerGithubId: ownerBId, ownerReset: true },
            ownerBId,
            'b',
            new Date(),
            {
              ownerResetFailAfterAuditAppend: async () => {
                throw new Error('injected');
              },
            },
          ),
        /injected/,
      );
      const auditRows = await integrationPrisma(db).auditLog.count({
        where: { action: 'member.owner.reset', targetId: ownerBId },
      });
      assert.equal(
        auditRows,
        1,
        'mutant must persist audit outside reset transaction rollback',
      );
      const refreshed = await db.member.findUnique({ where: { id: ownerA.id } });
      void refreshed;
    } finally {
      sandbox.cleanup();
      await integrationPrisma(db).member.deleteMany({ where: { githubId: { in: [ownerAId, ownerBId] } } }).catch(
        () => undefined,
      );
      await integrationPrisma(db).user.delete({ where: { id: userA.id } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'mutation: non-transactional owner reset breaks P1-a rollback proof on TiDB',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for owner reset mutation tests');
      return;
    }

    const sandbox = createStudioLintSandbox();
    copyAuthMutationTree(sandbox);
    mutateSignInPolicyNoTransaction(sandbox);
    const { runOwnerRecoveryAndAllowlist } = await importSandboxModule<
      typeof import('../src/server/auth/sign-in-policy.ts')
    >(sandbox, 'src/server/auth/sign-in-policy.ts');

    const db = createDb({ url: tidbUrl });
    const ownerAId = `${Date.now()}01`.slice(0, 20);
    const ownerBId = `${Date.now()}02`.slice(0, 20);
    const userA = await db.user.create({ data: { name: 'A' } });
    const ownerA = await db.member.create({
      data: {
        githubId: ownerAId,
        login: 'a',
        role: 'owner',
        status: 'active',
        userId: userA.id,
      },
    });
    const adapter = createStudioAdapter({ db });
    await adapter.createSession!({
      sessionToken: `s-${ownerAId}`,
      userId: userA.id,
      expires: new Date(Date.now() + 120_000),
    });

    try {
      await assert.rejects(
        () =>
          runOwnerRecoveryAndAllowlist(
            db,
            { ownerGithubId: ownerBId, ownerReset: true },
            ownerBId,
            'b',
            new Date(),
            {
              ownerResetFailAfterAuditAppend: async () => {
                throw new Error('injected');
              },
            },
          ),
        /injected/,
      );
      const refreshed = await db.member.findUnique({ where: { id: ownerA.id } });
      assert.equal(
        refreshed?.status,
        'disabled',
        'mutant must leave peer owner disabled, proving the real transactional test would fail',
      );
    } finally {
      sandbox.cleanup();
      await integrationPrisma(db).member.deleteMany({ where: { githubId: { in: [ownerAId, ownerBId] } } }).catch(
        () => undefined,
      );
      await integrationPrisma(db).user.delete({ where: { id: userA.id } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'mutation: plain roster lock fails disabled-owner re-enable interleave on TiDB',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for owner reset mutation tests');
      return;
    }

    const sandbox = createStudioLintSandbox();
    copyAuthMutationTree(sandbox);
    mutateSignInPolicyNoResetLock(sandbox);
    const { runOwnerRecoveryAndAllowlist } = await importSandboxModule<
      typeof import('../src/server/auth/sign-in-policy.ts')
    >(sandbox, 'src/server/auth/sign-in-policy.ts');
    const { setMemberStatus } = await importSandboxModule<
      typeof import('../src/server/auth/member-status-service.ts')
    >(sandbox, 'src/server/auth/member-status-service.ts');

    const db = createDb({ url: tidbUrl });
    const envGithubId = `${Date.now()}01`.slice(0, 20);
    const ownerAGithubId = `${Date.now()}02`.slice(0, 20);
    const ownerYGithubId = `${Date.now()}03`.slice(0, 20);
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
      const refreshedY = await db.member.findUnique({ where: { id: ownerY.id } });
      const mutantSurvived =
        activeOwners > 1 ||
        (refreshedY?.role === 'owner' && refreshedY.status === 'active');
      assert.ok(
        mutantSurvived,
        'plain roster mutant must leave extra active owners when disabled owner is re-enabled at barrier',
      );
    } finally {
      sandbox.cleanup();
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
  'mutation: skip demotion only breaks env-owner P1-b race on TiDB',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for owner reset mutation tests');
      return;
    }

    const sandbox = createStudioLintSandbox();
    copyAuthMutationTree(sandbox);
    mutateSignInPolicySkipResetDemotion(sandbox);
    const { runOwnerRecoveryAndAllowlist } = await importSandboxModule<
      typeof import('../src/server/auth/sign-in-policy.ts')
    >(sandbox, 'src/server/auth/sign-in-policy.ts');
    const { disableMember } = await importSandboxModule<
      typeof import('../src/server/auth/member-status-service.ts')
    >(sandbox, 'src/server/auth/member-status-service.ts');

    const raceBarrier = createIterationBarrier(2);
    const db = createDb({ url: tidbUrl });
    const ownerAId = `${Date.now()}11`.slice(0, 20);
    const envOwnerId = `${Date.now()}12`.slice(0, 20);
    const userA = await db.user.create({ data: { name: 'A' } });
    const userB = await db.user.create({ data: { name: 'B' } });
    const ownerA = await db.member.create({
      data: {
        githubId: ownerAId,
        login: 'a',
        role: 'owner',
        status: 'active',
        userId: userA.id,
      },
    });
    const envOwner = await db.member.create({
      data: {
        githubId: envOwnerId,
        login: 'e',
        role: 'owner',
        status: 'active',
        userId: userB.id,
      },
    });
    const clientDisable = createDb({ url: tidbUrl });
    const clientReset = createDb({ url: tidbUrl });
    try {
      await Promise.allSettled([
        disableMember(clientDisable, envOwner.id, ownerA.id, new Date(), {
          awaitRaceBarrier: raceBarrier,
        }).finally(() => clientDisable.$disconnect()),
        runOwnerRecoveryAndAllowlist(
          clientReset,
          { ownerGithubId: envOwnerId, ownerReset: true },
          envOwnerId,
          'e',
          new Date(),
          { awaitRaceBarrier: raceBarrier },
        ).finally(() => clientReset.$disconnect()),
      ]);
      const peerA = await db.member.findUnique({ where: { id: ownerA.id } });
      assert.equal(peerA?.status, 'active', 'skip demotion mutant must leave peer owner active');
      void envOwner;
      void ownerA;
    } finally {
      sandbox.cleanup();
      await integrationPrisma(db).member.deleteMany({ where: { githubId: { in: [ownerAId, envOwnerId] } } });
      await integrationPrisma(db).user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
      await db.$disconnect();
    }
  },
);

test(
  'mutation: plain owner lock read breaks concurrent owner disable race on TiDB',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for owner reset mutation tests');
      return;
    }

    const sandbox = createStudioLintSandbox();
    copyAuthMutationTree(sandbox);
    mutateOwnerLockPlainRead(sandbox);
    const { disableMember } = await importSandboxModule<
      typeof import('../src/server/auth/member-status-service.ts')
    >(sandbox, 'src/server/auth/member-status-service.ts');

    let badIterations = 0;
    for (let iteration = 0; iteration < 20; iteration += 1) {
      const raceBarrier = createIterationBarrier(2);
      const db = createDb({ url: tidbUrl });
      const ownerAId = `${Date.now()}${iteration}01`.slice(0, 20);
      const ownerBId = `${Date.now()}${iteration}02`.slice(0, 20);
      const userA = await db.user.create({ data: { name: 'A' } });
      const userB = await db.user.create({ data: { name: 'B' } });
      const ownerA = await db.member.create({
        data: {
          githubId: ownerAId,
          login: `a-${iteration}`,
          role: 'owner',
          status: 'active',
          userId: userA.id,
        },
      });
      const ownerB = await db.member.create({
        data: {
          githubId: ownerBId,
          login: `b-${iteration}`,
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

      await integrationPrisma(db).member.deleteMany({ where: { githubId: { in: [ownerAId, ownerBId] } } });
      await integrationPrisma(db).user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
      await db.$disconnect();
    }

    sandbox.cleanup();
    assert.ok(
      badIterations >= 1,
      `mutant lock removal must break race proof (bad iterations ${badIterations}/20)`,
    );
  },
);