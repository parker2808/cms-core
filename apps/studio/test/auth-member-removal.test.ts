import assert from 'node:assert/strict';
import { test } from 'node:test';

import { removeMember,RemoveMemberError } from '../src/server/auth/member-removal-service.ts';
import { createAuthTestDb } from './auth-fixtures.ts';

const BASE = new Date('2026-03-01T00:00:00.000Z');

test('removeMember deletes member, sessions, and writes audit', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await db.member.create({
    data: { githubId: '10', login: 'oa', role: 'owner', status: 'active' },
  });
  await db.member.create({
    data: { githubId: '11', login: 'ob', role: 'owner', status: 'active' },
  });
  const target = await db.member.create({
    data: {
      githubId: '12',
      login: 'mem',
      role: 'member',
      status: 'active',
      userId: 'u-1',
    },
  });
  await db.session.create({
    data: {
      tokenHash: 'h1',
      csrfHash: 'c'.repeat(64),
      userId: 'u-1',
      expires: new Date(BASE.getTime() + 60_000),
      createdAt: BASE,
      lastSeenAt: BASE,
      uaLabel: null,
    },
  });
  await removeMember(db, target.id, owner.id, BASE);
  assert.equal(await db.member.findUnique({ where: { id: target.id } }), null);
  assert.equal(db.__sessions.size, 0);
  const audit = db.__audits.find((row) => row.action === 'member.remove');
  assert.ok(audit);
});

test('removeMember refuses last active owner', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await db.member.create({
    data: { githubId: '1', login: 'o', role: 'owner', status: 'active' },
  });
  await assert.rejects(
    () => removeMember(db, owner.id, owner.id, BASE),
    (error: unknown) => error instanceof RemoveMemberError && error.code === 'self_last_owner',
  );
});

test('removeMember rolls back on injected post-audit failure', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await db.member.create({
    data: { githubId: '20', login: 'oa', role: 'owner', status: 'active' },
  });
  await db.member.create({
    data: { githubId: '21', login: 'ob', role: 'owner', status: 'active' },
  });
  const target = await db.member.create({
    data: { githubId: '22', login: 't', role: 'member', status: 'active' },
  });
  await assert.rejects(
  () =>
      removeMember(db, target.id, owner.id, BASE, {
        memberStatusFailAfterAuditAppend: async () => {
          throw new Error('injected');
        },
      }),
    /injected/,
  );
  assert.ok(await db.member.findUnique({ where: { id: target.id } }));
  assert.equal(db.__audits.filter((row) => row.action === 'member.remove').length, 0);
});