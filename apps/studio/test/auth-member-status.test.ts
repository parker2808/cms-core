import assert from 'node:assert/strict';
import { test } from 'node:test';

import { disableMember } from '../src/server/auth/member-status-service.ts';
import { SESSION_SLIDING_MS } from '../src/server/auth/session-lifetime.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { createAuthTestDb } from './auth-fixtures.ts';

const BASE = new Date('2026-03-01T00:00:00.000Z');

test('disableMember sets status and deletes sessions in one transaction', async () => {
  const db = createAuthTestDb(() => BASE);
  const adapter = createStudioAdapter({ db, now: () => BASE });
  const user = await adapter.createUser!({
    id: 'p',
    name: 'm',
    email: '',
    emailVerified: null,
  });
  const member = await db.member.create({
    data: {
      githubId: '55',
      login: 'mem',
      role: 'member',
      status: 'active',
      userId: user.id,
    },
  });
  await adapter.createSession!({
    sessionToken: 'tok-1',
    userId: user.id,
    expires: new Date(BASE.getTime() + SESSION_SLIDING_MS),
  });
  await adapter.createSession!({
    sessionToken: 'tok-2',
    userId: user.id,
    expires: new Date(BASE.getTime() + SESSION_SLIDING_MS),
  });
  assert.equal(db.__sessions.size, 2);

  await disableMember(db, member.id, 'actor-m1', BASE);
  const refreshed = await db.member.findUnique({ where: { id: member.id } });
  assert.equal(refreshed?.status, 'disabled');
  assert.equal(db.__sessions.size, 0);
});

test('disableMember refuses last active owner', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await db.member.create({
    data: { githubId: '1', login: 'o', role: 'owner', status: 'active' },
  });
  await assert.rejects(disableMember(db, owner.id, null, BASE), /last active owner/);
});

test('disableMember writes member.disable audit with actor, no IP fields', async () => {
  const db = createAuthTestDb(() => BASE);
  const ownerA = await db.member.create({
    data: { githubId: '10', login: 'oa', role: 'owner', status: 'active' },
  });
  await db.member.create({
    data: { githubId: '11', login: 'ob', role: 'owner', status: 'active' },
  });
  const target = await db.member.create({
    data: { githubId: '12', login: 'mem', role: 'member', status: 'active' },
  });
  await disableMember(db, target.id, ownerA.id, BASE);
  const row = db.__audits.find(
    (entry) => entry.action === 'member.disable' && entry.targetId === target.id,
  );
  assert.ok(row);
  assert.equal(row!.actorId, ownerA.id);
  assert.equal(row!.action, 'member.disable');
  assert.equal('ip' in (row as object), false);
  assert.equal('auditIp' in (row as object), false);
});

test('disable path locks active owners before update', async () => {
  const db = createAuthTestDb(() => BASE);
  let lockStep = 0;
  const originalTransaction = db.$transaction.bind(db);
  db.$transaction = async (fn, options) =>
    originalTransaction(async (tx) => {
      const originalLock = tx.lockOwnerRows.bind(tx);
      tx.lockOwnerRows = async (...args) => {
        lockStep = 1;
        return originalLock(...args);
      };
      return fn(tx);
    }, options);
  let updateStep = 0;
  const originalUpdate = db.member.update.bind(db.member);
  db.member.update = (async (...args: Parameters<typeof originalUpdate>) => {
    updateStep = lockStep === 1 ? 2 : -1;
    return originalUpdate(...args);
  }) as unknown as typeof db.member.update;
  await db.member.create({
    data: { githubId: '20', login: 'o1', role: 'owner', status: 'active' },
  });
  await db.member.create({
    data: { githubId: '21', login: 'o2', role: 'owner', status: 'active' },
  });
  const victim = await db.member.create({
    data: { githubId: '22', login: 'o-victim', role: 'owner', status: 'active' },
  });
  await disableMember(db, victim.id, null, BASE);
  assert.equal(updateStep, 2);
});

test('mutation: disabling owner uses locked rows not plain findMany roster', async () => {
  const db = createAuthTestDb(() => BASE);
  let findManyCalls = 0;
  const originalFindMany = db.member.findMany.bind(db.member);
  db.member.findMany = async (...args: Parameters<typeof originalFindMany>) => {
    findManyCalls += 1;
    return originalFindMany(...args);
  };
  const owner = await db.member.create({
    data: { githubId: '30', login: 'o', role: 'owner', status: 'active' },
  });
  await db.member.create({
    data: { githubId: '31', login: 'o2', role: 'owner', status: 'active' },
  });
  await disableMember(db, owner.id, null, BASE);
  assert.equal(findManyCalls, 0);
});