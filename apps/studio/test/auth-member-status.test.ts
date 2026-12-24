import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { createMemberStatusActionConfig } from '../src/server/auth/member-action-config.ts';
import {
  disableMember,
  MemberStatusError,
  setMemberStatus,
} from '../src/server/auth/member-status-service.ts';
import { SESSION_SLIDING_MS } from '../src/server/auth/session-lifetime.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { defineAction } from '../src/server/http/define-action.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { actionHeaders, HTTP_TEST_ORIGIN, seedSession } from './http-test-helpers.ts';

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

  const actor = await db.member.create({
    data: { githubId: '57', login: 'act', role: 'owner', status: 'active' },
  });
  await disableMember(db, member.id, actor.id, BASE);
  const refreshed = await db.member.findUnique({ where: { id: member.id } });
  assert.equal(refreshed?.status, 'disabled');
  assert.equal(db.__sessions.size, 0);
});

test('disableMember refuses last active owner', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await db.member.create({
    data: { githubId: '1', login: 'o', role: 'owner', status: 'active' },
  });
  await assert.rejects(
    disableMember(db, owner.id, null, BASE),
    (error: unknown) =>
      error instanceof MemberStatusError &&
      error.code === 'last_owner' &&
      /last active owner/.test(error.message),
  );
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

test('setMemberStatus refuses an actor who is not an active owner and writes nothing (S2g PR9)', async () => {
  const db = createAuthTestDb(() => BASE);
  await db.member.create({
    data: { githubId: '40', login: 'o1', role: 'owner', status: 'active' },
  });
  const plainMember = await db.member.create({
    data: { githubId: '41', login: 'm1', role: 'member', status: 'active' },
  });
  const target = await db.member.create({
    data: { githubId: '42', login: 'm2', role: 'member', status: 'active' },
  });
  await assert.rejects(
    setMemberStatus(db, target.id, 'disabled', plainMember.id, BASE),
    (error: unknown) => error instanceof MemberStatusError && error.code === 'forbidden',
  );
  const row = await db.member.findUnique({ where: { id: target.id } });
  assert.equal(row?.status, 'active');
  assert.equal(db.__audits.some((entry) => entry.action === 'member.disable'), false);
});

test('setMemberStatus re-checks the actor under the owner lock, not only before it (S2g PR9)', async () => {
  const db = createAuthTestDb(() => BASE);
  const actor = await db.member.create({
    data: { githubId: '50', login: 'a', role: 'owner', status: 'active' },
  });
  await db.member.create({
    data: { githubId: '51', login: 'b', role: 'owner', status: 'active' },
  });
  const target = await db.member.create({
    data: { githubId: '52', login: 'm', role: 'member', status: 'active' },
  });
  // The actor passed the caller's check, then was disabled before the owner lock is taken.
  await assert.rejects(
    disableMember(db, target.id, actor.id, BASE, {
      memberStatusBeforeOwnerLock: async () => {
        await db.member.update({ where: { id: actor.id }, data: { status: 'disabled' } });
      },
    }),
    (error: unknown) => error instanceof MemberStatusError && error.code === 'forbidden',
  );
  const row = await db.member.findUnique({ where: { id: target.id } });
  assert.equal(row?.status, 'active');
  assert.equal(db.__audits.some((entry) => entry.action === 'member.disable'), false);
});

test('setMemberStatus with an active owner actor still disables a member (S2g PR9)', async () => {
  const db = createAuthTestDb(() => BASE);
  const actor = await db.member.create({
    data: { githubId: '60', login: 'a', role: 'owner', status: 'active' },
  });
  const target = await db.member.create({
    data: { githubId: '61', login: 'm', role: 'member', status: 'active' },
  });
  await setMemberStatus(db, target.id, 'disabled', actor.id, BASE);
  const row = await db.member.findUnique({ where: { id: target.id } });
  assert.equal(row?.status, 'disabled');
});

test('setMemberStatus refuses to enable a member for a disabled or non-owner actor (S2g PR9)', async () => {
  const db = createAuthTestDb(() => BASE);
  await db.member.create({
    data: { githubId: '70', login: 'o1', role: 'owner', status: 'active' },
  });
  const disabledOwner = await db.member.create({
    data: { githubId: '71', login: 'dis', role: 'owner', status: 'disabled' },
  });
  const plainMember = await db.member.create({
    data: { githubId: '72', login: 'pm', role: 'member', status: 'active' },
  });
  const target = await db.member.create({
    data: { githubId: '73', login: 'tgt', role: 'member', status: 'disabled' },
  });
  for (const actor of [disabledOwner, plainMember]) {
    await assert.rejects(
      setMemberStatus(db, target.id, 'active', actor.id, BASE),
      (error: unknown) => error instanceof MemberStatusError && error.code === 'forbidden',
    );
  }
  const row = await db.member.findUnique({ where: { id: target.id } });
  assert.equal(row?.status, 'disabled');
  assert.equal(db.__audits.some((entry) => entry.action === 'member.enable'), false);
});

type OwnerSession = Awaited<ReturnType<typeof seedSession>>;

function memberStatusAction(
  db: ReturnType<typeof createAuthTestDb>,
  session: OwnerSession,
  status: 'disabled' | 'active',
  setStatus?: typeof setMemberStatus,
  extraHeaders: Record<string, string> = {},
) {
  return defineAction(createMemberStatusActionConfig(status, setStatus ? { setStatus } : {}), {
    db,
    studioOrigin: HTTP_TEST_ORIGIN,
    now: () => BASE,
    headersForTest: actionHeaders(session.plain, session.csrf, extraHeaders),
  });
}

const DOC_CLIENT_IP = '203.0.113.7';
const AUDIT_PEPPER = randomBytes(32);

/** Sets the Vercel client-IP trust switch and an audit pepper for one run, then restores the env. */
async function withVercelAuditEnv<T>(run: () => Promise<T>): Promise<T> {
  const keys = ['VERCEL', 'AUDIT_IP_PEPPER_CURRENT', 'AUDIT_IP_PEPPER_1'] as const;
  const saved = keys.map((key) => [key, process.env[key]] as const);
  process.env.VERCEL = '1';
  process.env.AUDIT_IP_PEPPER_CURRENT = '1';
  process.env.AUDIT_IP_PEPPER_1 = AUDIT_PEPPER.toString('hex');
  try {
    return await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test('members.manage status action: a non-owner gets FORBIDDEN and nothing changes (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const member = await seedSession(db, BASE, 'member');
  const target = await db.member.create({
    data: { githubId: '80', login: 'tgt', role: 'member', status: 'active' },
  });
  const action = memberStatusAction(db, member, 'disabled');
  const result = (await action(member.csrf, { memberId: target.id })) as {
    ok: boolean;
    error?: { code: string };
  };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'FORBIDDEN');
  assert.equal((await db.member.findUnique({ where: { id: target.id } }))?.status, 'active');
  assert.equal(db.__audits.some((entry) => entry.action === 'member.disable'), false);
});

test('members.manage status action: a missing or wrong CSRF token is refused before any write (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const target = await db.member.create({
    data: { githubId: '81', login: 'tgt', role: 'member', status: 'active' },
  });
  const action = memberStatusAction(db, owner, 'disabled');
  for (const token of ['', 'wrong-csrf-token']) {
    const result = (await action(token, { memberId: target.id })) as {
      ok: boolean;
      error?: { code: string };
    };
    assert.equal(result.ok, false);
    assert.equal(result.error?.code, 'CSRF_INVALID');
  }
  assert.equal((await db.member.findUnique({ where: { id: target.id } }))?.status, 'active');
  assert.equal(db.__audits.some((entry) => entry.action === 'member.disable'), false);
});

test('members.manage status action: the last active owner is blocked, not thrown (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const action = memberStatusAction(db, owner, 'disabled');
  const result = await action(owner.csrf, { memberId: owner.memberId });
  assert.deepEqual(result, { ok: true, data: { blocked: 'last_owner' } });
  assert.equal((await db.member.findUnique({ where: { id: owner.memberId } }))?.status, 'active');
  assert.equal(db.__audits.some((entry) => entry.action === 'member.disable'), false);
});

test('members.manage status action: an unknown member id is blocked as not_found (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const action = memberStatusAction(db, owner, 'disabled');
  const result = await action(owner.csrf, { memberId: 'no-such-member' });
  assert.deepEqual(result, { ok: true, data: { blocked: 'not_found' } });
});

test('members.manage disable writes member.disable with the session actor (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const target = await db.member.create({
    data: { githubId: '82', login: 'tgt', role: 'member', status: 'active' },
  });
  const action = memberStatusAction(db, owner, 'disabled');
  const result = await action(owner.csrf, { memberId: target.id });
  assert.deepEqual(result, { ok: true, data: { memberId: target.id, status: 'disabled' } });
  assert.equal((await db.member.findUnique({ where: { id: target.id } }))?.status, 'disabled');
  const row = db.__audits.find(
    (entry) => entry.action === 'member.disable' && entry.targetId === target.id,
  );
  assert.ok(row);
  assert.equal(row!.actorId, owner.memberId);
  assert.equal(row!.outcome, 'ok');
});

test('members.manage enable re-activates a disabled member and writes member.enable (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const target = await db.member.create({
    data: { githubId: '83', login: 'tgt', role: 'member', status: 'disabled' },
  });
  const action = memberStatusAction(db, owner, 'active');
  const result = await action(owner.csrf, { memberId: target.id });
  assert.deepEqual(result, { ok: true, data: { memberId: target.id, status: 'active' } });
  assert.equal((await db.member.findUnique({ where: { id: target.id } }))?.status, 'active');
  assert.ok(
    db.__audits.some(
      (entry) =>
        entry.action === 'member.enable' &&
        entry.targetId === target.id &&
        entry.actorId === owner.memberId,
    ),
  );
});

test('members.manage status action takes the actor from the session, never from input (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const target = await db.member.create({
    data: { githubId: '84', login: 'tgt', role: 'member', status: 'active' },
  });
  const action = memberStatusAction(db, owner, 'disabled');
  const jsonResult = (await action(owner.csrf, {
    memberId: target.id,
    actorId: 'forged-actor',
  } as { memberId: string })) as { ok: boolean; error?: { code: string } };
  assert.equal(jsonResult.ok, false);
  assert.equal(jsonResult.error?.code, 'VALIDATION_ERROR');

  const form = new FormData();
  form.set('_csrf', owner.csrf);
  form.set('memberId', target.id);
  form.set('actorMemberId', 'forged-actor');
  const formResult = (await action(form)) as { ok: boolean; error?: { code: string } };
  assert.equal(formResult.ok, false);
  assert.equal(formResult.error?.code, 'VALIDATION_ERROR');

  assert.equal((await db.member.findUnique({ where: { id: target.id } }))?.status, 'active');
  assert.equal(db.__audits.some((entry) => entry.action === 'member.disable'), false);
});

test('members.manage status action always passes the session actor id, never null, to setMemberStatus (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const target = await db.member.create({
    data: { githubId: '85', login: 'tgt', role: 'member', status: 'active' },
  });
  const calls: Array<Parameters<typeof setMemberStatus>> = [];
  const spy = async (...args: Parameters<typeof setMemberStatus>) => {
    calls.push(args);
  };
  const action = memberStatusAction(db, owner, 'disabled', spy);
  const result = await action(owner.csrf, { memberId: target.id });
  assert.deepEqual(result, { ok: true, data: { memberId: target.id, status: 'disabled' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]![1], target.id);
  assert.equal(calls[0]![2], 'disabled');
  assert.equal(typeof calls[0]![3], 'string');
  assert.equal(calls[0]![3], owner.memberId);
  assert.equal(typeof calls[0]![6]?.requestId, 'string');
});

test('members.manage status action maps a forbidden refusal and hides every other error (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const target = await db.member.create({
    data: { githubId: '86', login: 'tgt', role: 'member', status: 'active' },
  });
  const forbidden = memberStatusAction(db, owner, 'disabled', async () => {
    throw new MemberStatusError('forbidden', 'actor must be an active owner');
  });
  assert.deepEqual(await forbidden(owner.csrf, { memberId: target.id }), {
    ok: true,
    data: { blocked: 'forbidden' },
  });

  const broken = memberStatusAction(db, owner, 'disabled', async () => {
    throw new Error('internal-detail-not-for-clients');
  });
  const result = (await broken(owner.csrf, { memberId: target.id })) as {
    ok: boolean;
    error?: { code: string };
  };
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'UNAVAILABLE');
  assert.equal(JSON.stringify(result).includes('internal-detail-not-for-clients'), false);
});

test('members.manage disable writes the request id and the HMAC client IP on the audit row (S2g PR10)', async () => {
  await withVercelAuditEnv(async () => {
    const db = createAuthTestDb(() => BASE);
    const owner = await seedSession(db, BASE, 'owner');
    const target = await db.member.create({
      data: { githubId: '87', login: 'tgt', role: 'member', status: 'active' },
    });
    const action = memberStatusAction(db, owner, 'disabled', undefined, {
      'x-vercel-forwarded-for': DOC_CLIENT_IP,
    });
    const result = await action(owner.csrf, { memberId: target.id });
    assert.deepEqual(result, { ok: true, data: { memberId: target.id, status: 'disabled' } });

    const row = db.__audits.find(
      (entry) => entry.action === 'member.disable' && entry.targetId === target.id,
    );
    assert.ok(row);
    assert.match(
      String(row.requestId),
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    const ipRows = db.__auditIpRows.filter((ipRow) => ipRow.auditId === row.id);
    assert.equal(ipRows.length, 1);
    assert.equal(ipRows[0]!.keyVer, 1);
    assert.equal(
      ipRows[0]!.ipHmac,
      createHmac('sha256', AUDIT_PEPPER).update(DOC_CLIENT_IP, 'utf8').digest('hex'),
    );
    assert.equal(JSON.stringify(db.__audits).includes(DOC_CLIENT_IP), false);
  });
});

test('members.manage: an owner may disable themselves when a second active owner remains (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const second = await db.member.create({
    data: { githubId: '88', login: 'o2', role: 'owner', status: 'active' },
  });
  const action = memberStatusAction(db, owner, 'disabled');
  const result = await action(owner.csrf, { memberId: owner.memberId });
  assert.deepEqual(result, { ok: true, data: { memberId: owner.memberId, status: 'disabled' } });
  assert.equal((await db.member.findUnique({ where: { id: owner.memberId } }))?.status, 'disabled');
  assert.equal((await db.member.findUnique({ where: { id: second.id } }))?.status, 'active');
  const row = db.__audits.find(
    (entry) => entry.action === 'member.disable' && entry.targetId === owner.memberId,
  );
  assert.equal(row?.actorId, owner.memberId);
});

test('members.manage disable revokes the target member sessions and keeps the actor session (S2g PR10)', async () => {
  const db = createAuthTestDb(() => BASE);
  const owner = await seedSession(db, BASE, 'owner');
  const target = await seedSession(db, BASE, 'member');
  const userIdsWithSession = () => [...db.__sessions.values()].map((row) => row.userId);
  assert.equal(userIdsWithSession().includes(target.userId), true);

  const action = memberStatusAction(db, owner, 'disabled');
  const result = await action(owner.csrf, { memberId: target.memberId });
  assert.deepEqual(result, { ok: true, data: { memberId: target.memberId, status: 'disabled' } });
  assert.equal(userIdsWithSession().includes(target.userId), false);
  assert.equal(userIdsWithSession().includes(owner.userId), true);
});

test('the exported member actions map disable to disabled and enable to active (S2g PR10)', () => {
  // actions.ts is a 'use server' module whose defineAction calls read env at import time, so this asserts its source.
  const source = readFileSync(
    new URL('../app/(studio)/settings/members/actions.ts', import.meta.url),
    'utf8',
  );
  assert.match(source, /^'use server';/);
  assert.match(
    source,
    /export const disableMember = defineAction\(createMemberStatusActionConfig\('disabled'\)\);/,
  );
  assert.match(
    source,
    /export const enableMember = defineAction\(createMemberStatusActionConfig\('active'\)\);/,
  );
});