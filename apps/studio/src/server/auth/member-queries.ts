import type { StudioDb } from '../db/studio-db-types.ts';
import { type Actor,can } from './policy.ts';

/** Members per list (WF-2.3). One extra row is read to learn whether the list was cut. */
export const MEMBER_LIST_LIMIT = 100;

/** Project chips per member. */
export const MEMBER_PROJECT_LIMIT = 50;

/** Sessions per My sessions list. */
export const MY_SESSION_LIMIT = 50;

export type MemberQueryCtx = {
  db: Pick<StudioDb, 'member' | 'session' | '$transaction'>;
  actor: Actor;
};

/** Thrown before any query runs. Carries no message beyond its code. */
export class MemberQueryForbiddenError extends Error {
  readonly code = 'forbidden' as const;

  constructor() {
    super('forbidden');
    this.name = 'MemberQueryForbiddenError';
  }
}

export type MemberProjectChip = {
  key: string;
  name: string;
  role: string;
  /** Project status is `archived`; there is no hard delete, so this is the "deleted project" chip. */
  archived: boolean;
};

export type MemberRow = {
  id: string;
  login: string;
  role: string;
  status: string;
  lastLoginAt: Date | null;
  projects: MemberProjectChip[];
};

export type MemberListPage = {
  members: MemberRow[];
  truncated: boolean;
};

/** One My sessions read. `truncated` is true only when a row beyond MY_SESSION_LIMIT exists. */
export type MySessionPage = {
  sessions: MySessionRow[];
  truncated: boolean;
};

/** No row id is returned: the screen needs none, and ids must not reach the browser payload. */
export type MySessionRow = {
  createdAt: Date;
  lastSeenAt: Date;
  expires: Date;
  uaLabel: string | null;
};

/** Allow-listed columns only. No token, hash, GitHub id or email field is selectable here. */
const MEMBER_SELECT = {
  id: true,
  login: true,
  role: true,
  status: true,
  lastLoginAt: true,
  projects: {
    select: {
      role: true,
      project: { select: { key: true, name: true, status: true } },
    },
    orderBy: { project: { key: 'asc' } },
    take: MEMBER_PROJECT_LIMIT,
  },
} as const;

const SESSION_SELECT = {
  createdAt: true,
  lastSeenAt: true,
  expires: true,
  uaLabel: true,
} as const;

type MemberRecord = {
  id: string;
  login: string;
  role: string;
  status: string;
  lastLoginAt: Date | null;
  projects: Array<{
    role: string;
    project: { key: string; name: string; status: string };
  }>;
};

function toMemberRow(row: MemberRecord): MemberRow {
  return {
    id: row.id,
    login: row.login,
    role: row.role,
    status: row.status,
    lastLoginAt: row.lastLoginAt,
    projects: row.projects.map((link) => ({
      key: link.project.key,
      name: link.project.name,
      role: link.role,
      archived: link.project.status === 'archived',
    })),
  };
}

/**
 * Member roster for the members screen (WF-2.3). `can()` runs first: without `members.manage`
 * no query is sent. Results are bounded by MEMBER_LIST_LIMIT.
 */
export async function listMembers(ctx: MemberQueryCtx): Promise<MemberListPage> {
  if (!can(ctx.actor, 'members.manage')) {
    throw new MemberQueryForbiddenError();
  }
  // member.findMany is tx-only on StudioDb (db-policy trap), so the roster read runs in a transaction.
  const rows = await ctx.db.$transaction((tx) =>
    tx.member.findMany({
      orderBy: [{ login: 'asc' }, { id: 'asc' }],
      take: MEMBER_LIST_LIMIT + 1,
      select: MEMBER_SELECT,
    }),
  );
  return {
    members: rows.slice(0, MEMBER_LIST_LIMIT).map(toMemberRow),
    truncated: rows.length > MEMBER_LIST_LIMIT,
  };
}

/**
 * Active sessions of the signed-in member only. The user id comes from the actor's own member row,
 * never from input. No `can()` check: every authenticated active member may list their own sessions.
 * A disabled or unknown member, or one with no linked user, gets an empty list and no session query runs.
 * Expired rows are not returned. One extra row is read so `truncated` is true only when more than
 * MY_SESSION_LIMIT sessions exist, not when exactly that many do.
 */
export async function listMySessions(ctx: MemberQueryCtx, now: Date = new Date()): Promise<MySessionPage> {
  if (ctx.actor === null) {
    throw new MemberQueryForbiddenError();
  }
  const member = await ctx.db.member.findUnique({
    where: { id: ctx.actor.memberId },
    select: { userId: true, status: true },
  });
  if (member?.status !== 'active' || !member.userId) {
    return { sessions: [], truncated: false };
  }
  const rows = await ctx.db.session.findMany({
    where: { userId: member.userId, expires: { gt: now } },
    orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
    take: MY_SESSION_LIMIT + 1,
    select: SESSION_SELECT,
  });
  return {
    sessions: rows.slice(0, MY_SESSION_LIMIT),
    truncated: rows.length > MY_SESSION_LIMIT,
  };
}
