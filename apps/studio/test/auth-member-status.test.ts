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

  await disableMember(db, member.id, BASE);
  const refreshed = await db.member.findUnique({ where: { id: member.id } });
  assert.equal(refreshed?.status, 'disabled');
  assert.equal(db.__sessions.size, 0);
});

test('disableMember refuses last active owner', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await db.member.create({
    data: { githubId: '1', login: 'o', role: 'owner', status: 'active' },
  });
  await assert.rejects(disableMember(db, owner.id, BASE), /last active owner/);
});