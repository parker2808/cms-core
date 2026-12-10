import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { maybeAppendLoginDenied } from '../src/server/audit/login-denied.ts';
import {
  parseOwnerGithubId,
  parseOwnerReset,
  runOwnerRecoveryAndAllowlist,
} from '../src/server/auth/sign-in-policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/index.ts';
import { copyAuthMutationTree, createStudioLintSandbox } from './auth-temp-sandbox.ts';

type MemberRow = {
  id: string;
  githubId: string;
  login: string;
  role: string;
  status: string;
  userId: string | null;
  disabledAt: Date | null;
  lastLoginAt: Date | null;
};

function createPolicyDb() {
  const members = new Map<string, MemberRow>();
  const sessions: Array<{ userId: string }> = [];
  const audits: Array<Record<string, unknown>> = [];
  let id = 0;
  const lockOwnerRows = async () =>
    [...members.values()]
      .filter((row) => row.role === 'owner')
      .map((row) => ({
        id: row.id,
        role: row.role,
        status: row.status,
        userId: row.userId,
      }));

  const db = {
    user: {
      async create() {
        return { id: 'u1', name: null, image: null };
      },
      async findUnique() {
        return null;
      },
      async update() {
        return { id: 'u1', name: null, image: null };
      },
    },
    account: {
      async create() {
        return { id: 'a1', userId: 'u1', provider: 'github', providerAccountId: '1' };
      },
      async findFirst() {
        return null;
      },
    },
    member: {
      async findUnique({ where }: { where: { githubId?: string; id?: string } }) {
        if (where.githubId) {
          return [...members.values()].find((row) => row.githubId === where.githubId) ?? null;
        }
        if (where.id) return members.get(where.id) ?? null;
        return null;
      },
      async findMany({
        where,
      }: {
        where: { role: string; id?: { not: string } };
      }) {
        return [...members.values()].filter((row) => {
          if (row.role !== where.role) return false;
          if (where.id?.not && row.id === where.id.not) return false;
          return true;
        });
      },
      async create({ data }: { data: Partial<MemberRow> & { githubId: string; login: string } }) {
        const row: MemberRow = {
          id: `m-${++id}`,
          githubId: data.githubId,
          login: data.login,
          role: data.role ?? 'member',
          status: data.status ?? 'active',
          userId: data.userId ?? null,
          disabledAt: data.disabledAt ?? null,
          lastLoginAt: data.lastLoginAt ?? null,
        };
        members.set(row.id, row);
        return row;
      },
      async update({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<MemberRow>;
      }) {
        const row = members.get(where.id);
        assert.ok(row);
        Object.assign(row, data);
        return row;
      },
      async updateMany({
        where,
        data,
      }: {
        where: { id: { in: string[] } };
        data: Partial<MemberRow>;
      }) {
        for (const memberId of where.id.in) {
          const row = members.get(memberId);
          if (row) Object.assign(row, data);
        }
        return { count: where.id.in.length };
      },
    },
    session: {
      async deleteMany({ where }: { where: { userId: { in: string[] } } }) {
        const before = sessions.length;
        for (let index = sessions.length - 1; index >= 0; index -= 1) {
          if (where.userId.in.includes(sessions[index]!.userId)) {
            sessions.splice(index, 1);
          }
        }
        return { count: before - sessions.length };
      },
    },
    auditIp: {
      async create() {
        return { auditId: 'a' };
      },
    },
    rateLimitBucket: {
      async upsert() {
        return { key: 'k', count: 0, windowStart: new Date() };
      },
      async findUnique() {
        return null;
      },
      async findMany() {
        return [];
      },
      async deleteMany() {
        return { count: 0 };
      },
    },
    auditLog: {
      async findFirst() {
        return null;
      },
      async findMany() {
        return [];
      },
      async create({
        data,
        select,
      }: {
        data: Record<string, unknown>;
        select?: { id: boolean };
      }) {
        audits.push(data);
        const row = { id: `a-${audits.length}` };
        return select?.id ? row : row;
      },
    },
    async $disconnect() {},
    async $transaction<T>(fn: (tx: StudioTx) => Promise<T>, options?: unknown) {
      void options;
      const tx = {
        member: db.member,
        user: db.user,
        account: db.account,
        session: db.session,
        auditLog: db.auditLog,
        auditIp: db.auditIp,
        rateLimitBucket: db.rateLimitBucket,
        lockOwnerRows,
      };
      return fn(tx as unknown as StudioTx);
    },
  };
  return {
    db: db as unknown as StudioDb,
    members,
    sessions,
    audits,
  };
}

test('owner github id parsing (P2-R8)', () => {
  assert.equal(parseOwnerGithubId('12345'), '12345');
  assert.equal(parseOwnerGithubId('abc'), null);
});

test('owner reset flag exact 1 only (P2-R12)', () => {
  assert.equal(parseOwnerReset('1'), true);
  assert.equal(parseOwnerReset('0'), false);
  assert.equal(parseOwnerReset(' 1 '), false);
  assert.equal(parseOwnerReset('true'), false);
});

test('active member allowed; unknown denied', async () => {
  const { db } = createPolicyDb();
  await db.member.create({
    data: { githubId: '200', login: 'editor', role: 'member', status: 'active' },
  });
  const ok = await runOwnerRecoveryAndAllowlist(
    db,
    { ownerGithubId: '999', ownerReset: false },
    '200',
    'editor',
  );
  assert.equal(ok.allowed, true);
  const deny = await runOwnerRecoveryAndAllowlist(
    db,
    { ownerGithubId: '999', ownerReset: false },
    '300',
    'stranger',
  );
  assert.equal(deny.allowed, false);
});

test('unset owner env does not admit empty github id at policy', async () => {
  const { db } = createPolicyDb();
  const decision = await runOwnerRecoveryAndAllowlist(
    db,
    { ownerGithubId: null, ownerReset: false },
    '',
    'empty',
  );
  assert.equal(decision.allowed, false);
});

test('disabled member denied', async () => {
  const { db } = createPolicyDb();
  await db.member.create({
    data: {
      githubId: '400',
      login: 'disabled',
      role: 'member',
      status: 'disabled',
    },
  });
  const decision = await runOwnerRecoveryAndAllowlist(
    db,
    { ownerGithubId: null, ownerReset: false },
    '400',
    'disabled',
  );
  assert.equal(decision.allowed, false);
  if (!decision.allowed) assert.equal(decision.reason, 'disabled');
});

test('owner sign-in with ownerReset false leaves other owners active', async () => {
  const { db, members } = createPolicyDb();
  const other = await db.member.create({
    data: {
      githubId: '888',
      login: 'other-owner',
      role: 'owner',
      status: 'active',
      userId: 'user-other',
    },
  });
  const decision = await runOwnerRecoveryAndAllowlist(
    db,
    { ownerGithubId: '100', ownerReset: false },
    '100',
    'owner',
  );
  assert.equal(decision.allowed, true);
  assert.equal(members.get(other.id)?.status, 'active');
  assert.equal(members.get(other.id)?.role, 'owner');
});

test('owner id always owner with reset disabling others in one transaction', async () => {
  const { db, members, sessions, audits } = createPolicyDb();
  const other = await db.member.create({
    data: {
      githubId: '888',
      login: 'other-owner',
      role: 'owner',
      status: 'active',
      userId: 'user-other',
    },
  });
  sessions.push({ userId: 'user-other' });
  const decision = await runOwnerRecoveryAndAllowlist(
    db,
    { ownerGithubId: '100', ownerReset: true },
    '100',
    'owner',
  );
  assert.equal(decision.allowed, true);
  const disabled = members.get(other.id);
  assert.equal(disabled?.status, 'disabled');
  assert.equal(sessions.length, 0);
  assert.ok(audits.some((row) => row.action === 'member.owner.reset'));
});

test('DB error denies (section 3 row 4)', async () => {
  const { db } = createPolicyDb();
  (db.member as unknown as { findUnique: () => Promise<never> }).findUnique = async () => {
    throw new Error('db down');
  };
  await assert.rejects(
    runOwnerRecoveryAndAllowlist(
      db,
      { ownerGithubId: null, ownerReset: false },
      '500',
      'x',
    ),
  );
});

test('denied audit at most once per id per hour (P2-R13)', async () => {
  const { db } = createPolicyDb();
  const now = new Date('2026-01-01T10:00:00.000Z');
  let auditCreates = 0;
  let recentDenied: { id: string } | null = null;
  const auditLog = db.auditLog as unknown as {
    findMany: () => Promise<Array<{ id: string }>>;
    create: () => Promise<{ id: string }>;
  };
  auditLog.findMany = async () => (recentDenied ? [recentDenied] : []);
  auditLog.create = async () => {
    auditCreates += 1;
    if (!recentDenied) recentDenied = { id: 'a' };
    return { id: 'a' };
  };
  await maybeAppendLoginDenied(db, '900', now);
  await maybeAppendLoginDenied(db, '900', now);
  assert.equal(auditCreates, 1);
});

test('ownerReset if(true) sandbox mutant disables peer owners', async () => {
  const sandbox = createStudioLintSandbox();
  copyAuthMutationTree(sandbox);
  const abs = join(sandbox.studioDir, 'src/server/auth/sign-in-policy.ts');
  const text = readFileSync(abs, 'utf8').replaceAll('if (env.ownerReset)', 'if (true)');
  writeFileSync(abs, text);
  try {
    const href = `${pathToFileURL(abs).href}?ownerResetMut=${Date.now()}`;
    const { runOwnerRecoveryAndAllowlist: runMutant } = (await import(href)) as typeof import('../src/server/auth/sign-in-policy.ts');
    const { db, members } = createPolicyDb();
    const other = await db.member.create({
      data: {
        githubId: '888',
        login: 'peer',
        role: 'owner',
        status: 'active',
        userId: 'peer-u',
      },
    });
    const decision = await runMutant(
      db,
      { ownerGithubId: '100', ownerReset: false },
      '100',
      'owner',
    );
    assert.equal(decision.allowed, true);
    assert.equal(members.get(other.id)?.status, 'disabled');
  } finally {
    sandbox.cleanup();
  }
});