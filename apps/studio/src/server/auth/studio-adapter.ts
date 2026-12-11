import type {
  Adapter,
  AdapterAccount,
  AdapterSession,
  AdapterUser,
} from 'next-auth/adapters';

import type { AuthDb } from './auth-db.ts';
import {
  isSessionExpired,
  nextSessionExpiry,
  shouldRefreshSessionLastSeen,
} from './session-lifetime.ts';
import { generateCsrfToken, hashCsrfToken, hashSessionToken } from './token-hash.ts';

export type StudioAdapterOptions = {
  db: AuthDb;
  now?: () => Date;
  uaLabelForSession?: () => string | null;
};

function toAdapterUser(row: {
  id: string;
  name: string | null;
  image: string | null;
}): AdapterUser {
  return {
    id: row.id,
    name: row.name,
    image: row.image,
    email: '',
    emailVerified: null,
  };
}

async function memberAllowsSession(
  db: AuthDb,
  userId: string,
): Promise<boolean> {
  const member = await db.member.findUnique({
    where: { userId },
    select: { status: true },
  });
  return member?.status === 'active';
}

/**
 * Custom Auth.js database adapter (P2-K2): hashed session tokens only, no OAuth token columns.
 */
export function createStudioAdapter(options: StudioAdapterOptions): Adapter {
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const uaLabelForSession = options.uaLabelForSession ?? (() => null);

  return {
    async createUser(user) {
      const created = await db.user.create({
        data: {
          name: user.name ?? null,
          image: user.image ?? null,
        },
      });
      return toAdapterUser(created);
    },

    async getUser(id) {
      const row = await db.user.findUnique({ where: { id } });
      return row ? toAdapterUser(row) : null;
    },

    async getUserByAccount({ provider, providerAccountId }) {
      const account = await db.account.findFirst({
        where: { provider, providerAccountId },
        include: { user: true },
      });
      return account?.user ? toAdapterUser(account.user) : null;
    },

    /** Always null: P2-R10 blocks email account linking (Auth.js requires the method for database sessions). */
    async getUserByEmail() {
      return null;
    },

    async updateUser(user) {
      const updated = await db.user.update({
        where: { id: user.id },
        data: {
          name: user.name ?? undefined,
          image: user.image ?? undefined,
        },
      });
      return toAdapterUser(updated);
    },

    async linkAccount(account) {
      const stripped: Pick<
        AdapterAccount,
        'userId' | 'type' | 'provider' | 'providerAccountId'
      > = {
        userId: account.userId,
        type: account.type,
        provider: account.provider,
        providerAccountId: account.providerAccountId,
      };
      await db.account.create({
        data: {
          userId: stripped.userId,
          provider: stripped.provider,
          providerAccountId: stripped.providerAccountId,
        },
      });
      return stripped as AdapterAccount;
    },

    async createSession({ sessionToken, userId, expires }) {
      const tokenHash = hashSessionToken(sessionToken);
      const createdAt = now();
      const uaLabel = uaLabelForSession();
      const csrfPlain = generateCsrfToken();
      await db.session.create({
        data: {
          tokenHash,
          csrfHash: hashCsrfToken(csrfPlain),
          userId,
          expires,
          createdAt,
          lastSeenAt: createdAt,
          uaLabel,
        },
      });
      return { sessionToken, userId, expires } satisfies AdapterSession;
    },

    async getSessionAndUser(sessionToken) {
      const tokenHash = hashSessionToken(sessionToken);
      const row = await db.session.findUnique({
        where: { tokenHash },
        include: { user: true },
      });
      if (!row) return null;

      const current = now();
      if (isSessionExpired(current, row)) {
        await db.session.delete({ where: { id: row.id } });
        return null;
      }

      if (!(await memberAllowsSession(db, row.userId))) {
        await db.session.delete({ where: { id: row.id } });
        return null;
      }

      return {
        session: {
          sessionToken,
          userId: row.userId,
          expires: row.expires,
        },
        user: toAdapterUser(row.user),
      };
    },

    async updateSession({ sessionToken }) {
      const tokenHash = hashSessionToken(sessionToken);
      const row = await db.session.findUnique({ where: { tokenHash } });
      if (!row) return null;

      const current = now();
      if (isSessionExpired(current, row)) {
        await db.session.delete({ where: { id: row.id } });
        return null;
      }

      if (!(await memberAllowsSession(db, row.userId))) {
        await db.session.delete({ where: { id: row.id } });
        return null;
      }

      if (!shouldRefreshSessionLastSeen(row.lastSeenAt, current)) {
        return {
          sessionToken,
          userId: row.userId,
          expires: row.expires,
        };
      }

      const expires = nextSessionExpiry(row.createdAt, current);
      const updated = await db.session.update({
        where: { id: row.id },
        data: {
          expires,
          lastSeenAt: current,
        },
      });
      return {
        sessionToken,
        userId: updated.userId,
        expires: updated.expires,
      };
    },

    async deleteSession(sessionToken) {
      const tokenHash = hashSessionToken(sessionToken);
      const row = await db.session.findUnique({ where: { tokenHash } });
      if (!row) return null;
      await db.session.delete({ where: { id: row.id } });
      return {
        sessionToken,
        userId: row.userId,
        expires: row.expires,
      };
    },
  };
}