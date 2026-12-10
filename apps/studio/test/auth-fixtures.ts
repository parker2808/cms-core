import type { AuthDb } from '../src/server/auth/auth-db.ts';
import type { StudioAuthEnv } from '../src/server/auth/auth-env.ts';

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

export type AuthTestDb = AuthDb & {
  __users: Map<string, UserRow>;
  __sessions: Map<string, SessionRow>;
  __members: Map<string, MemberRow>;
  __audits: Record<string, unknown>[];
};

export function createAuthTestDb(now: () => Date): AuthTestDb {
  const users = new Map<string, UserRow>();
  const sessions = new Map<string, SessionRow>();
  const members = new Map<string, MemberRow>();
  const accounts: AccountRow[] = [];
  const projectMembers: ProjectMemberRow[] = [];
  const audits: Array<Record<string, unknown>> = [];
  let idSeq = 0;
  const nextId = (prefix: string) => `${prefix}-${++idSeq}`;

  const db = {
    __users: users,
    __sessions: sessions,
    __members: members,
    __audits: audits,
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
        where: { tokenHash: string };
        include?: { user: boolean };
      }) {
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
        data: Partial<Pick<SessionRow, 'expires' | 'lastSeenAt'>>;
      }) {
        const row = [...sessions.values()].find((entry) => entry.id === where.id);
        if (!row) throw new Error('session missing');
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
        } else if (where?.userId && 'in' in where.userId) {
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
    auditLog: {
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
      async create({ data }: { data: Record<string, unknown> }) {
        audits.push({ ...data, at: now() });
        return { id: nextId('audit') };
      },
    },
    async $queryRaw(strings: TemplateStringsArray) {
      const sql = String.raw(strings);
      if (sql.includes('FOR UPDATE') && sql.includes('Member')) {
        return [...members.values()]
          .filter((row) => row.role === 'owner' && row.status === 'active')
          .map((row) => ({ id: row.id, role: row.role, status: row.status }));
      }
      return [];
    },
    async $executeRaw() {
      return 0;
    },
    async $transaction<T>(fn: (tx: AuthDb) => Promise<T>, options?: unknown) {
      void options;
      return fn(db as unknown as AuthDb);
    },
  };

  return db as unknown as AuthTestDb;
}