import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { disableMember } from '../src/server/auth/member-status-service.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { createDb } from '../src/server/db/index.ts';
import {
  copyAuthMutationTree,
  createStudioLintSandbox,
  type StudioSandbox,
} from './auth-temp-sandbox.ts';

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const TIMEOUT_MS = 180_000;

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

async function importSandboxPolicy(sandbox: StudioSandbox) {
  const abs = join(sandbox.studioDir, 'src/server/auth/sign-in-policy.ts');
  const href = `${pathToFileURL(abs).href}?mut=${Date.now()}`;
  return import(href) as Promise<typeof import('../src/server/auth/sign-in-policy.ts')>;
}

function mutateSignInPolicyNoTransaction(sandbox: StudioSandbox) {
  const rel = 'src/server/auth/sign-in-policy.ts';
  const abs = join(sandbox.studioDir, rel);
  const source = readFileSync(abs, 'utf8');
  const anchor = 'await db.$transaction(async (tx: SignInDb) => {';
  const close = '    });\n    return { allowed: true };';
  if (!source.includes(anchor) || !source.includes(close)) {
    throw new Error('transaction anchor missing');
  }
  writeFileSync(
    abs,
    source
      .replace(anchor, '{\n      const tx: SignInDb = db;\n      /* mutant: no transaction */')
      .replace(close, '    }\n    return { allowed: true };'),
  );
}

function mutateOwnerLockPlainRead(sandbox: StudioSandbox) {
  const rel = 'src/server/auth/owner-active-lock.ts';
  const abs = join(sandbox.studioDir, rel);
  const source = readFileSync(abs, 'utf8');
  const anchor = `  await tx.$executeRaw\`SET SESSION tidb_txn_mode = 'pessimistic'\`;
  return tx.$queryRaw<LockedOwnerRow[]>\`
    SELECT id, role, status, userId
    FROM Member
    WHERE role = \${'owner'} AND status = \${'active'}
    ORDER BY id
    FOR UPDATE\`;`;
  if (!source.includes(anchor)) throw new Error('lock anchor missing');
  const replacement = `  const roster = await tx.member.findMany({
    select: { id: true, role: true, status: true, userId: true },
  });
  return roster.filter((row) => row.role === 'owner' && row.status === 'active');`;
  writeFileSync(abs, source.replace(anchor, replacement));
}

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
    const { runOwnerRecoveryAndAllowlist } = await importSandboxPolicy(sandbox);

    const db = createDb({ url: tidbUrl });
    const ownerAId = `${Date.now()}01`;
    const ownerBId = `${Date.now()}02`;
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
              ownerResetFailAfterMutations: async () => {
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
      await db.member.deleteMany({ where: { githubId: { in: [ownerAId, ownerBId] } } }).catch(
        () => undefined,
      );
      await db.user.delete({ where: { id: userA.id } }).catch(() => undefined);
      await db.$disconnect();
    }
  },
);

test(
  'mutation: plain owner lock read breaks P1-b race proof on TiDB',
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
    const { runOwnerRecoveryAndAllowlist } = await importSandboxPolicy(sandbox);

    let badIterations = 0;
    const dbProbe = createDb({ url: tidbUrl });
    await dbProbe.$disconnect();

    for (let iteration = 0; iteration < 10; iteration += 1) {
      const raceBarrier = createIterationBarrier(2);
      const db = createDb({ url: tidbUrl });
      const ownerAId = `${Date.now()}${iteration}01`.slice(0, 20);
      const ownerBId = `${Date.now()}${iteration}02`.slice(0, 20);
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
      await db.member.create({
        data: {
          githubId: ownerBId,
          login: 'b',
          role: 'owner',
          status: 'active',
          userId: userB.id,
        },
      });

      const clientA = createDb({ url: tidbUrl });
      const clientB = createDb({ url: tidbUrl });
      await Promise.allSettled([
        disableMember(clientA, ownerA.id, null, new Date(), { awaitRaceBarrier: raceBarrier }).finally(
          () => clientA.$disconnect(),
        ),
        runOwnerRecoveryAndAllowlist(
          clientB,
          { ownerGithubId: ownerBId, ownerReset: true },
          ownerBId,
          'b',
          new Date(),
          { awaitRaceBarrier: raceBarrier },
        ).finally(() => clientB.$disconnect()),
      ]);

      const activeOwners = await db.member.count({
        where: { role: 'owner', status: 'active' },
      });
      if (activeOwners < 1) {
        badIterations += 1;
      }

      await db.member.deleteMany({ where: { githubId: { in: [ownerAId, ownerBId] } } });
      await db.user.deleteMany({ where: { id: { in: [userA.id, userB.id] } } });
      await db.$disconnect();
    }

    sandbox.cleanup();
    assert.ok(
      badIterations >= 1,
      `mutant lock removal must break race proof (bad iterations ${badIterations}/10)`,
    );
  },
);