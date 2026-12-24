import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  listMembers,
  listMySessions,
  MEMBER_LIST_LIMIT,
  MEMBER_PROJECT_LIMIT,
  type MemberQueryCtx,
  MemberQueryForbiddenError,
  MY_SESSION_LIMIT,
} from '../src/server/auth/member-queries.ts';
import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';

const NOW = new Date('2026-12-24T00:00:00Z');
const PAST = new Date('2026-12-01T00:00:00Z');
const FUTURE = new Date('2027-01-31T00:00:00Z');
const LONG_LOGIN = `long-login-${'b'.repeat(28)}`;

// Obviously fake markers. Each must never appear in any query select or any result.
const SECRET_MARKERS = ['FIXTURE-TOKEN-HASH-OWN', 'FIXTURE-CSRF-HASH-OWN', 'FIXTURE-TOKEN-HASH-OTHER'];
const SECRET_KEY_PATTERN = /token|hash|csrf|email|github/i;

type Row = Record<string, unknown>;
type Call = { op: string; args: Row };

function projectRow(links: Array<{ role: string; key: string; name: string; status: string }>) {
  return links.map((link) => ({
    role: link.role,
    project: { key: link.key, name: link.name, status: link.status },
  }));
}

const MEMBERS: Row[] = [
  {
    id: 'm-owner',
    login: 'owner-login',
    role: 'owner',
    status: 'active',
    lastLoginAt: NOW,
    userId: 'u-owner',
    githubId: 'FIXTURE-GH-OWNER',
    projects: projectRow([
      { role: 'editor', key: 'alpha', name: 'Alpha', status: 'active' },
      { role: 'viewer', key: 'beta', name: 'Beta', status: 'archived' },
    ]),
  },
  {
    id: 'm-member',
    login: LONG_LOGIN,
    role: 'member',
    status: 'disabled',
    lastLoginAt: null,
    userId: 'u-member',
    githubId: 'FIXTURE-GH-MEMBER',
    projects: projectRow([{ role: 'viewer', key: 'alpha', name: 'Alpha', status: 'active' }]),
  },
];

const SESSIONS: Row[] = [
  {
    id: 's-own-1',
    userId: 'u-owner',
    createdAt: PAST,
    lastSeenAt: NOW,
    expires: FUTURE,
    uaLabel: 'Browser on macOS',
    tokenHash: 'FIXTURE-TOKEN-HASH-OWN',
    csrfHash: 'FIXTURE-CSRF-HASH-OWN',
  },
  {
    id: 's-own-expired',
    userId: 'u-owner',
    createdAt: PAST,
    lastSeenAt: PAST,
    expires: PAST,
    uaLabel: null,
    tokenHash: 'FIXTURE-TOKEN-HASH-OWN-OLD',
    csrfHash: 'FIXTURE-CSRF-HASH-OWN-OLD',
  },
  {
    id: 's-other',
    userId: 'u-member',
    createdAt: PAST,
    lastSeenAt: NOW,
    expires: FUTURE,
    uaLabel: 'Other browser',
    tokenHash: 'FIXTURE-TOKEN-HASH-OTHER',
    csrfHash: 'FIXTURE-CSRF-HASH-OTHER',
  },
];

// Applies a select (including nested select, take) the way the database would: only selected keys come back.
function pick(row: Row, select: Row): Row {
  const out: Row = {};
  for (const [key, spec] of Object.entries(select)) {
    if (spec === true) {
      out[key] = row[key];
      continue;
    }
    const nested = (spec as { select: Row; take?: number }).select;
    const value = row[key];
    const take = (spec as { take?: number }).take;
    if (Array.isArray(value)) {
      out[key] = value.slice(0, take ?? value.length).map((item) => pick(item as Row, nested));
    } else {
      out[key] = value === null || value === undefined ? value : pick(value as Row, nested);
    }
  }
  return out;
}

// Honours the where shapes these queries send: equality and `gt` on dates.
function matches(row: Row, where: Row | undefined): boolean {
  if (where === undefined) return true;
  return Object.entries(where).every(([field, condition]) => {
    const value = row[field];
    if (typeof condition === 'object' && condition !== null && 'gt' in condition) {
      return (value as Date).getTime() > ((condition as { gt: Date }).gt).getTime();
    }
    return value === condition;
  });
}

function makeDb(): { db: Pick<StudioDb, 'member' | 'session' | '$transaction'>; calls: Call[] } {
  const calls: Call[] = [];
  // Roster reads exist only inside a transaction, as on the real StudioDb. A top-level findMany is absent.
  const tx = {
    member: {
      findMany: async (args: Row) => {
        calls.push({ op: 'tx.member.findMany', args });
        const take = args.take as number | undefined;
        return MEMBERS.slice(0, take).map((row) => pick(row, args.select as Row));
      },
    },
  };
  const db = {
    $transaction: async (fn: (handle: typeof tx) => Promise<unknown>) => fn(tx),
    member: {
      findUnique: async (args: Row) => {
        calls.push({ op: 'member.findUnique', args });
        const where = args.where as Row;
        const row = MEMBERS.find((member) => matches(member, where));
        return row === undefined ? null : pick(row, args.select as Row);
      },
    },
    session: {
      findMany: async (args: Row) => {
        calls.push({ op: 'session.findMany', args });
        const take = args.take as number | undefined;
        return SESSIONS.filter((row) => matches(row, args.where as Row))
          .slice(0, take)
          .map((row) => pick(row, args.select as Row));
      },
    },
  };
  return { db: db as unknown as Pick<StudioDb, 'member' | 'session' | '$transaction'>, calls };
}

function ctxFor(
  actor: AuthenticatedActor | null,
  db: Pick<StudioDb, 'member' | 'session' | '$transaction'>,
): MemberQueryCtx {
  return { db, actor };
}

const OWNER: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const MEMBER: AuthenticatedActor = { memberId: 'm-member', role: 'member', projects: { alpha: 'viewer' } };

/** Every select key, at any depth, of every query sent. */
function selectKeys(calls: Call[]): string[] {
  const keys: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value !== 'object' || value === null) return;
    for (const [key, child] of Object.entries(value)) {
      keys.push(key);
      walk(child);
    }
  };
  for (const call of calls) walk(call.args.select);
  return keys;
}

/** Every key, at any depth, of a returned value, plus its JSON text. */
function returnedKeysAndText(value: unknown): { keys: string[]; text: string } {
  const keys: string[] = [];
  const walk = (item: unknown) => {
    if (Array.isArray(item)) item.forEach(walk);
    else if (item instanceof Date) return;
    else if (typeof item === 'object' && item !== null) {
      for (const [key, child] of Object.entries(item)) {
        keys.push(key);
        walk(child);
      }
    }
  };
  walk(value);
  return { keys, text: JSON.stringify(value) };
}

test('listMembers: a non-owner gets forbidden and no query runs', async () => {
  const { db, calls } = makeDb();
  await assert.rejects(listMembers(ctxFor(MEMBER, db)), (error) => {
    assert.ok(error instanceof MemberQueryForbiddenError);
    assert.equal(error.code, 'forbidden');
    return true;
  });
  assert.equal(calls.length, 0, 'no member query may run for a non-owner');
});

test('listMembers: an anonymous actor gets forbidden and no query runs', async () => {
  const { db, calls } = makeDb();
  await assert.rejects(listMembers(ctxFor(null, db)), MemberQueryForbiddenError);
  assert.equal(calls.length, 0);
});

test('listMembers: an owner gets the WF-2.3 columns, the archived project chip and a 39-character login', async () => {
  const { db, calls } = makeDb();
  const page = await listMembers(ctxFor(OWNER, db));
  assert.equal(page.truncated, false);
  assert.deepEqual(page.members, [
    {
      id: 'm-owner',
      login: 'owner-login',
      role: 'owner',
      status: 'active',
      lastLoginAt: NOW,
      projects: [
        { key: 'alpha', name: 'Alpha', role: 'editor', archived: false },
        { key: 'beta', name: 'Beta', role: 'viewer', archived: true },
      ],
    },
    {
      id: 'm-member',
      login: LONG_LOGIN,
      role: 'member',
      status: 'disabled',
      lastLoginAt: null,
      projects: [{ key: 'alpha', name: 'Alpha', role: 'viewer', archived: false }],
    },
  ]);
  assert.equal(LONG_LOGIN.length, 39);
  assert.deepEqual(
    calls.map((call) => call.op),
    ['tx.member.findMany'],
  );
});

test('listMembers: results are bounded and the nested project list is bounded too', async () => {
  const { db, calls } = makeDb();
  const extra: Row[] = Array.from({ length: MEMBER_LIST_LIMIT + 5 }, (_, index) => ({
    id: `m-bulk-${index}`,
    login: `bulk-${String(index).padStart(3, '0')}`,
    role: 'member',
    status: 'active',
    lastLoginAt: null,
    userId: null,
    githubId: 'FIXTURE-GH-BULK',
    projects: [],
  }));
  MEMBERS.push(...extra);
  try {
    const page = await listMembers(ctxFor(OWNER, db));
    assert.equal(page.members.length, MEMBER_LIST_LIMIT);
    assert.equal(page.truncated, true);
    assert.equal(calls[0]?.args.take, MEMBER_LIST_LIMIT + 1);
    const selectSource = calls[0]?.args.select as Row;
    assert.equal((selectSource.projects as Row).take, MEMBER_PROJECT_LIMIT);
  } finally {
    MEMBERS.splice(MEMBERS.length - extra.length, extra.length);
  }
});

test('listMembers: no token, hash, csrf, email or GitHub field in any select or returned object', async () => {
  const { db, calls } = makeDb();
  const page = await listMembers(ctxFor(OWNER, db));
  for (const key of selectKeys(calls)) {
    assert.equal(SECRET_KEY_PATTERN.test(key), false, `selected field ${key} must not be a secret or identity field`);
  }
  const returned = returnedKeysAndText(page);
  for (const key of returned.keys) {
    assert.equal(SECRET_KEY_PATTERN.test(key), false, `returned field ${key} must not be a secret or identity field`);
  }
  for (const marker of SECRET_MARKERS) {
    assert.equal(returned.text.includes(marker), false);
  }
});

test('listMySessions: returns only the actor\'s active sessions, never another user\'s', async () => {
  const { db, calls } = makeDb();
  const page = await listMySessions(ctxFor(OWNER, db), NOW);
  assert.deepEqual(page, {
    sessions: [
      {
        createdAt: PAST,
        lastSeenAt: NOW,
        expires: FUTURE,
        uaLabel: 'Browser on macOS',
      },
    ],
    truncated: false,
  });
  const sessionCall = calls.find((call) => call.op === 'session.findMany');
  assert.deepEqual((sessionCall?.args.where as Row).userId, 'u-owner', 'the query must filter to the actor user id');
});

test('listMySessions: an active member sees only their own session, not the owner\'s', async () => {
  const activeMember: Row = {
    id: 'm-active',
    login: 'active-login',
    role: 'member',
    status: 'active',
    lastLoginAt: NOW,
    userId: 'u-active',
    githubId: 'FIXTURE-GH-ACTIVE',
    projects: [],
  };
  const activeSession: Row = {
    id: 's-active',
    userId: 'u-active',
    createdAt: PAST,
    lastSeenAt: NOW,
    expires: FUTURE,
    uaLabel: 'Active browser',
    tokenHash: 'FIXTURE-TOKEN-HASH-ACTIVE',
    csrfHash: 'FIXTURE-CSRF-HASH-ACTIVE',
  };
  MEMBERS.push(activeMember);
  SESSIONS.push(activeSession);
  try {
    const { db } = makeDb();
    const page = await listMySessions(ctxFor({ memberId: 'm-active', role: 'member', projects: {} }, db), NOW);
    assert.deepEqual(
      page.sessions.map((row) => row.uaLabel),
      ['Active browser'],
    );
  } finally {
    MEMBERS.pop();
    SESSIONS.pop();
  }
});

test('listMySessions: a disabled member gets an empty list and no session query runs', async () => {
  const { db, calls } = makeDb();
  const page = await listMySessions(ctxFor(MEMBER, db), NOW);
  assert.deepEqual(page, { sessions: [], truncated: false });
  assert.equal(calls.some((call) => call.op === 'session.findMany'), false);
});

test('listMySessions: no token, hash or id field in any select or returned object', async () => {
  const { db, calls } = makeDb();
  const { sessions: rows } = await listMySessions(ctxFor(OWNER, db), NOW);
  const sessionSelect = calls.find((call) => call.op === 'session.findMany')?.args.select as Row | undefined;
  assert.equal(sessionSelect?.id, undefined, 'the session select must not read the id');
  for (const row of rows) {
    assert.equal('id' in row, false, 'a returned session has no id');
  }
  for (const key of selectKeys(calls)) {
    assert.equal(SECRET_KEY_PATTERN.test(key), false, `selected field ${key} must not be a secret field`);
  }
  const returned = returnedKeysAndText(rows);
  for (const key of returned.keys) {
    assert.equal(SECRET_KEY_PATTERN.test(key), false, `returned field ${key} must not be a secret field`);
  }
  for (const marker of SECRET_MARKERS) {
    assert.equal(returned.text.includes(marker), false);
  }
});

test('listMySessions: an anonymous actor gets forbidden and no query runs', async () => {
  const { db, calls } = makeDb();
  await assert.rejects(listMySessions(ctxFor(null, db), NOW), MemberQueryForbiddenError);
  assert.equal(calls.length, 0);
});

function extraOwnerSessions(count: number): Row[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `s-cap-${index}`,
    userId: 'u-owner',
    createdAt: PAST,
    lastSeenAt: NOW,
    expires: FUTURE,
    uaLabel: `cap browser ${index}`,
    tokenHash: `FIXTURE-CAP-TOKEN-${index}`,
    csrfHash: `FIXTURE-CAP-CSRF-${index}`,
  }));
}

test('listMySessions: exactly MY_SESSION_LIMIT sessions is not truncated; one more is', async () => {
  const before = SESSIONS.length;
  try {
    // The owner already has one active session (s-own-1), so 49 extra makes exactly 50.
    SESSIONS.push(...extraOwnerSessions(MY_SESSION_LIMIT - 1));
    const { db } = makeDb();
    const exact = await listMySessions(ctxFor(OWNER, db), NOW);
    assert.equal(exact.sessions.length, MY_SESSION_LIMIT);
    assert.equal(exact.truncated, false, 'exactly the limit is not truncated');

    SESSIONS.push(...extraOwnerSessions(1));
    const over = await listMySessions(ctxFor(OWNER, db), NOW);
    assert.equal(over.sessions.length, MY_SESSION_LIMIT, 'the list never exceeds the limit');
    assert.equal(over.truncated, true, 'one session beyond the limit sets truncated');
  } finally {
    SESSIONS.length = before;
  }
});

test('listMySessions: a member with no linked user gets an empty list', async () => {
  const { db, calls } = makeDb();
  const unlinked: AuthenticatedActor = { memberId: 'm-missing', role: 'member', projects: {} };
  const page = await listMySessions(ctxFor(unlinked, db), NOW);
  assert.deepEqual(page, { sessions: [], truncated: false });
  assert.equal(calls.some((call) => call.op === 'session.findMany'), false);
});
