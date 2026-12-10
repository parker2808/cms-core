import type { StudioAuthEnv } from '../src/server/auth/auth-env.ts';
import type { LockedOwnerRow, StudioDb, StudioTx } from '../src/server/db/index.ts';

export function studioTestEnv(overrides: Partial<StudioAuthEnv> = {}): StudioAuthEnv {
  return {
    authSecret: 'test-auth-secret-32-characters-min!!',
    githubClientId: 'test-github-id',
    githubClientSecret: 'test-github-client-secret',
    ownerGithubId: '99999',
    ownerReset: false,
    studioOrigin: null,
    databaseUrl: 'mysql://stub-local',
    ...overrides,
  };
}

type SessionRow = {
  id: string;
  tokenHash: string;
  csrfHash: string;
  userId: string;
  expires: Date;
  createdAt: Date;
  lastSeenAt: Date;
  uaLabel: string | null;
};

type UserRow = {
  id: string;
  name: string | null;
  image: string | null;
};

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

type AccountRow = {
  id: string;
  userId: string;
  provider: string;
  providerAccountId: string;
};

type ProjectMemberRow = {
  memberId: string;
  projectId: string;
  role: string;
};

export type AuthTestDb = Omit<StudioDb, 'member' | 'auditIp'> & {
  addProjectMember: (memberId: string, projectId: string, role: 'editor' | 'viewer') => void;
  member: StudioDb['member'] & {
    findMany: (args?: unknown) => Promise<unknown[]>;
  };
  auditIp: StudioDb['auditIp'] & {
    findMany: () => Promise<Array<{ auditId: string; ipHmac: string; keyVer: number; at: Date }>>;
    deleteMany: () => Promise<{ count: number }>;
  };
  __users: Map<string, UserRow>;
  __sessions: Map<string, SessionRow>;
  __members: Map<string, MemberRow>;
  __audits: Record<string, unknown>[];
  __auditIpRows: Array<{ auditId: string; ipHmac: string; keyVer: number; at: Date }>;
};

export function createAuthTestDb(now: () => Date): AuthTestDb {
  const users = new Map<string, UserRow>();
  const sessions = new Map<string, SessionRow>();
  const members = new Map<string, MemberRow>();
  const accounts: AccountRow[] = [];
  const projectMembers: ProjectMemberRow[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const auditIpRows: Array<{ auditId: string; ipHmac: string; keyVer: number; at: Date }> = [];
  const rateLimitRows = new Map<string, { key: string; windowStart: Date; count: number }>();
  let idSeq = 0;
  const nextId = (prefix: string) => `${prefix}-${++idSeq}`;

  const db = {
    addProjectMember(memberId: string, projectId: string, role: 'editor' | 'viewer') {
      projectMembers.push({ memberId, projectId, role });
    },
    __users: users,
    __sessions: sessions,
    __members: members,
    __audits: audits,
    __auditIpRows: auditIpRows,
    user: {
      async create({ data }: { data: { name: string | null; image: string | null } }) {
        const row: UserRow = { id: nextId('u'), name: data.name, image: data.image };
        users.set(row.id, row);
        return row;
      },
      async findUnique({ where }: { where: { id: string } }) {
        return users.get(where.id) ?? null;
      },
      async update({
        where,
        data,
      }: {
        where: { id: string };
        data: { name?: string; image?: string };
      }) {
        const row = users.get(where.id);
        if (!row) throw new Error('user missing');
        if (data.name !== undefined) row.name = data.name;
        if (data.image !== undefined) row.image = data.image;
        return row;
      },
    },
    account: {
      async create({
        data,
      }: {
        data: { userId: string; provider: string; providerAccountId: string };
      }) {
        const row = { id: nextId('a'), ...data };
        accounts.push(row);
        return row;
      },
      async findFirst({
        where,
        include,
      }: {
        where: { provider: string; providerAccountId: string };
        include?: { user: boolean };
      }) {
        const row = accounts.find(
          (entry) =>
            entry.provider === where.provider &&
            entry.providerAccountId === where.providerAccountId,
        );
        if (!row) return null;
        if (include?.user) {
          return { ...row, user: users.get(row.userId) ?? null };
        }
        return row;
      },
    },
    session: {
      async create({ data }: { data: Omit<SessionRow, 'id'> }) {
        const row: SessionRow = { id: nextId('s'), ...data };
        sessions.set(row.tokenHash, row);
        return row;
      },
      async findUnique({
        where,
        include,
      }: {
        where: { tokenHash?: string; id?: string };
        include?: { user: boolean };
      }) {
        if (where.id) {
          const row = [...sessions.values()].find((entry) => entry.id === where.id);
          if (!row) return null;
          if (include?.user) {
            return { ...row, user: users.get(row.userId) ?? null };
          }
          return row;
        }
        if (!where.tokenHash) return null;
        const row = sessions.get(where.tokenHash);
        if (!row) return null;
        if (include?.user) {
          return { ...row, user: users.get(row.userId) ?? null };
        }
        return row;
      },
      async update({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<Pick<SessionRow, 'expires' | 'lastSeenAt' | 'csrfHash'>>;
      }) {
        const row = [...sessions.values()].find((entry) => entry.id === where.id);
        if (!row) throw new Error('session missing');
        if (data.csrfHash) row.csrfHash = data.csrfHash;
        if (data.expires) row.expires = data.expires;
        if (data.lastSeenAt) row.lastSeenAt = data.lastSeenAt;
        return row;
      },
      async delete({ where }: { where: { id: string } }) {
        for (const [key, row] of sessions) {
          if (row.id === where.id) sessions.delete(key);
        }
        return { id: where.id };
      },
      async deleteMany({
        where,
      }: {
        where?: { userId?: string | { in: string[] }; id?: { in: string[] }; expires?: { lt: Date } };
      }) {
        let count = 0;
        if (where?.userId && typeof where.userId === 'string') {
          for (const [key, row] of sessions) {
            if (row.userId === where.userId) {
              sessions.delete(key);
              count += 1;
            }
          }
        } else if (
          where?.userId &&
          typeof where.userId === 'object' &&
          where.userId !== null &&
          'in' in where.userId
        ) {
          for (const [key, row] of sessions) {
            if (where.userId.in.includes(row.userId)) {
              sessions.delete(key);
              count += 1;
            }
          }
        }
        return { count };
      },
      async findMany() {
        return [...sessions.values()];
      },
    },
    member: {
      async findUnique({
        where,
        include,
      }: {
        where: { id?: string; githubId?: string; userId?: string };
        include?: { projects: boolean };
      }) {
        let row: MemberRow | undefined;
        if (where.id) row = members.get(where.id);
        else if (where.githubId) {
          row = [...members.values()].find((m) => m.githubId === where.githubId);
        } else if (where.userId) {
          row = [...members.values()].find((m) => m.userId === where.userId);
        }
        if (!row) return null;
        if (include?.projects) {
          const projects = projectMembers.filter((p) => p.memberId === row!.id);
          return { ...row, projects };
        }
        return row;
      },
      async findMany({
        where,
        select,
      }: {
        where?: { role?: string; id?: { not: string } };
        select?: { id: boolean; role?: boolean; status?: boolean; userId?: boolean };
      } = {}) {
        let rows = [...members.values()];
        if (where?.role) rows = rows.filter((r) => r.role === where.role);
        if (where?.id?.not) rows = rows.filter((r) => r.id !== where.id!.not);
        if (select) {
          return rows.map((r) => {
            const out: Record<string, unknown> = {};
            if (select.id) out.id = r.id;
            if (select.role) out.role = r.role;
            if (select.status) out.status = r.status;
            if (select.userId) out.userId = r.userId;
            return out;
          });
        }
        return rows;
      },
      async create({ data }: { data: Partial<MemberRow> & { githubId: string; login: string } }) {
        const row: MemberRow = {
          id: nextId('m'),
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
        if (!row) throw new Error('member missing');
        Object.assign(row, data);
        return row;
      },
      async updateMany({
        where,
        data,
      }: {
        where: {
          id?: { in: string[] };
          githubId?: string;
          userId?: null;
        };
        data: Partial<MemberRow>;
      }) {
        let count = 0;
        for (const row of members.values()) {
          if (where.id?.in && !where.id.in.includes(row.id)) continue;
          if (where.githubId !== undefined && row.githubId !== where.githubId) continue;
          if (where.userId === null && row.userId !== null) continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
    },
    auditIp: {
      async create({
        data,
      }: {
        data: { auditId: string; ipHmac: string; keyVer: number; at: Date };
      }) {
        auditIpRows.push(data);
        return data;
      },
      async findMany() {
        return auditIpRows;
      },
      async deleteMany() {
        const count = auditIpRows.length;
        auditIpRows.length = 0;
        return { count };
      },
    },
    rateLimitBucket: {
      async upsert({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { key: string; windowStart: Date; count: number };
        update: { count: number; windowStart: Date };
      }) {
        const existing = rateLimitRows.get(where.key);
        if (!existing) {
          rateLimitRows.set(where.key, { ...create });
          return create;
        }
        existing.count = update.count;
        existing.windowStart = update.windowStart;
        return existing;
      },
      async findUnique({ where }: { where: { key: string } }) {
        return rateLimitRows.get(where.key) ?? null;
      },
      async findMany() {
        return [...rateLimitRows.values()];
      },
      async deleteMany() {
        const count = rateLimitRows.size;
        rateLimitRows.clear();
        return { count };
      },
    },
    auditLog: {
      async findMany({
        where,
        take,
        cursor,
        skip,
        select,
      }: {
        where?: Record<string, unknown>;
        orderBy?: Array<Record<string, 'asc' | 'desc'>>;
        take?: number;
        cursor?: { id: string };
        skip?: number;
        select?: Record<string, boolean>;
      } = {}) {
        let rows = audits.map((row, index) => ({
          id: (row.id as string) ?? `audit-${index + 1}`,
          at: (row.at as Date) ?? now(),
          actorId: (row.actorId as string | null) ?? null,
          actorLogin: null,
          action: row.action as string,
          targetType: (row.targetType as string | null) ?? null,
          targetId: (row.targetId as string | null) ?? null,
          projectId: null,
          outcome: row.outcome as string,
          requestId: null,
          meta: row.meta ?? null,
        }));
        if (where?.action) rows = rows.filter((r) => r.action === where.action);
        if (where?.targetId) {
          rows = rows.filter((r) => r.targetId === where.targetId);
        }
        if (
          where?.at &&
          typeof where.at === 'object' &&
          where.at !== null &&
          'gte' in where.at
        ) {
          const gte = (where.at as { gte: Date }).gte;
          rows = rows.filter((r) => r.at >= gte);
        }
        rows.sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id));
        if (cursor) {
          const idx = rows.findIndex((r) => r.id === cursor.id);
          rows = rows.slice(idx + 1 + (skip ?? 0));
        }
        if (take !== undefined) rows = rows.slice(0, take);
        if (select) {
          return rows.map((r) => {
            const out: Record<string, unknown> = {};
            for (const key of Object.keys(select)) {
              if (select[key]) out[key] = r[key as keyof typeof r];
            }
            return out;
          });
        }
        return rows;
      },
      async findFirst({
        where,
      }: {
        where: {
          action?: string;
          targetId?: string;
          at?: { gte: Date };
        };
      }) {
        const match = audits.find((row) => {
          if (where.action && row.action !== where.action) return false;
          if (where.targetId && row.targetId !== where.targetId) return false;
          if (where.at?.gte && (row.at as Date) < where.at.gte) return false;
          return true;
        });
        return match ? { id: 'audit-existing' } : null;
      },
      async create({
        data,
        select,
      }: {
        data: Record<string, unknown>;
        select?: { id: boolean };
      }) {
        const id = nextId('audit');
        audits.push({ ...data, id, at: data.at ?? now() });
        if (select?.id) return { id };
        return { id };
      },
    },
    async $transaction<T>(fn: (tx: StudioTx) => Promise<T>, options?: unknown) {
      void options;
      const snapMembers = new Map(
        [...members.entries()].map(([key, row]) => [key, { ...row }] as const),
      );
      const snapUsers = new Map(
        [...users.entries()].map(([key, row]) => [key, { ...row }] as const),
      );
      const snapAccounts = [...accounts];
      const snapProjectMembers = [...projectMembers];
      const snapSessions = new Map(
        [...sessions.entries()].map(([key, row]) => [key, { ...row }] as const),
      );
      const snapRateLimit = new Map(
        [...rateLimitRows.entries()].map(([key, row]) => [key, { ...row }] as const),
      );
      const pendingAudits: Array<Record<string, unknown>> = [];
      const pendingAuditIp: typeof auditIpRows = [];

      const txAuditLog = {
        async create({
          data,
          select,
        }: {
          data: Record<string, unknown>;
          select?: { id: boolean };
        }) {
          const id = nextId('audit');
          pendingAudits.push({ ...data, id, at: data.at ?? now() });
          if (select?.id) return { id };
          return { id };
        },
      };
      const txAuditIp = {
        async create({ data }: { data: { auditId: string; ipHmac: string; keyVer: number; at: Date } }) {
          pendingAuditIp.push({ ...data });
          return data;
        },
      };

      const lockOwnerRows = async (
        lockOptions: { usePlainRosterForTests?: boolean } = {},
      ): Promise<LockedOwnerRow[]> => {
        const roster = [...members.values()].filter((row) => row.role === 'owner');
        if (lockOptions.usePlainRosterForTests) {
          return roster
            .filter((row) => row.status === 'active')
            .map((row) => ({
              id: row.id,
              role: row.role,
              status: row.status,
              userId: row.userId,
            }));
        }
        return roster.map((row) => ({
          id: row.id,
          role: row.role,
          status: row.status,
          userId: row.userId,
        }));
      };

      const removeMemberRows = async (memberId: string) => {
        const member = members.get(memberId);
        if (!member) throw new Error('member not found');
        for (let index = projectMembers.length - 1; index >= 0; index -= 1) {
          if (projectMembers[index]!.memberId === memberId) {
            projectMembers.splice(index, 1);
          }
        }
        if (member.userId) {
          for (const [key, row] of sessions) {
            if (row.userId === member.userId) sessions.delete(key);
          }
          for (let index = accounts.length - 1; index >= 0; index -= 1) {
            if (accounts[index]!.userId === member.userId) accounts.splice(index, 1);
          }
          users.delete(member.userId);
        }
        members.delete(memberId);
      };

      const tx = {
        member: db.member,
        user: db.user,
        account: db.account,
        session: db.session,
        auditLog: txAuditLog,
        auditIp: txAuditIp,
        rateLimitBucket: db.rateLimitBucket,
        lockOwnerRows,
        removeMemberRows,
      };

      try {
        const result = await fn(tx as unknown as StudioTx);
        audits.push(...pendingAudits);
        auditIpRows.push(...pendingAuditIp);
        return result;
      } catch (error) {
        members.clear();
        for (const [key, row] of snapMembers) members.set(key, row);
        users.clear();
        for (const [key, row] of snapUsers) users.set(key, row);
        accounts.length = 0;
        accounts.push(...snapAccounts);
        projectMembers.length = 0;
        projectMembers.push(...snapProjectMembers);
        sessions.clear();
        for (const [key, row] of snapSessions) sessions.set(key, row);
        rateLimitRows.clear();
        for (const [key, row] of snapRateLimit) rateLimitRows.set(key, row);
        void pendingAudits;
        void pendingAuditIp;
        throw error;
      }
    },
    async $disconnect() {},
  };

  return db as unknown as AuthTestDb;
}