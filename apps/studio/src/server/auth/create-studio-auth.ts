import type { NextRequest } from 'next/server';
import type { NextAuthConfig } from 'next-auth';
import NextAuth from 'next-auth';
import GitHub from 'next-auth/providers/github';

import { maybeAppendLoginDenied } from '../audit/login-denied.ts';
import { createDb } from '../db/index.ts';
import type { AuthDb } from './auth-db.ts';
import {
  assertAuthRuntimeEnv,
  readStudioAuthEnv,
  sessionCookieName,
  sessionCookieOptions,
  type StudioAuthEnv,
} from './auth-env.ts';
import { SESSION_REFRESH_INTERVAL_MS,SESSION_SLIDING_MS } from './session-lifetime.ts';
import { cleanupExpiredSessions } from './session-service.ts';
import {
  linkMemberToUser,
  runOwnerRecoveryAndAllowlist,
} from './sign-in-policy.ts';
import { createStudioAdapter } from './studio-adapter.ts';
import { coarseUaLabel } from './ua-label.ts';

export type CreateStudioAuthDeps = {
  env?: StudioAuthEnv;
  db?: AuthDb;
  now?: () => Date;
};

function buildConfig(
  env: StudioAuthEnv,
  db: AuthDb,
  request: NextRequest | undefined,
  now: () => Date,
): NextAuthConfig {
  const ua = coarseUaLabel(request?.headers.get('user-agent'));

  return {
    secret: env.authSecret,
    trustHost: true,
    session: {
      strategy: 'database',
      maxAge: Math.floor(SESSION_SLIDING_MS / 1000),
      updateAge: Math.floor(SESSION_REFRESH_INTERVAL_MS / 1000),
    },
    cookies: {
      sessionToken: {
        name: sessionCookieName(),
        options: sessionCookieOptions(),
      },
    },
    providers: [
      GitHub({
        clientId: env.githubClientId,
        clientSecret: env.githubClientSecret,
        authorization: { params: { scope: 'read:user' } },
      }),
    ],
    adapter: createStudioAdapter({
      db,
      now,
      uaLabelForSession: () => ua,
    }),
    callbacks: {
      async signIn({ account, profile }) {
        const githubId = String(profile?.id ?? account?.providerAccountId ?? '').trim();
        if (!/^\d+$/.test(githubId)) {
          try {
            await maybeAppendLoginDenied(db, githubId || 'unknown', now());
          } catch {
            return false;
          }
          return false;
        }
        const login =
          typeof profile?.login === 'string' && profile.login.length > 0
            ? profile.login
            : `github-${githubId}`;

        try {
          const decision = await runOwnerRecoveryAndAllowlist(
            db,
            {
              ownerGithubId: env.ownerGithubId,
              ownerReset: env.ownerReset,
            },
            githubId,
            login,
            now(),
          );
          if (!decision.allowed) {
            await maybeAppendLoginDenied(db, githubId, now());
            return false;
          }
          return true;
        } catch {
          return false;
        }
      },
      async session({ session, user }) {
        const member = await db.member.findUnique({
          where: { userId: user.id },
          include: { projects: true },
        });
        if (!member || member.status !== 'active') {
          return session;
        }
        const projects: Record<string, 'editor' | 'viewer'> = {};
        for (const assignment of member.projects) {
          if (assignment.role === 'editor' || assignment.role === 'viewer') {
            projects[assignment.projectId] = assignment.role;
          }
        }
        session.user = {
          ...session.user,
          id: user.id,
          memberId: member.id,
          role: member.role === 'owner' ? 'owner' : 'member',
          githubId: member.githubId,
          login: member.login,
          projects,
        };
        return session;
      },
    },
    events: {
      async signIn({ user, account }) {
        const githubId = String(account?.providerAccountId ?? '').trim();
        if (githubId && user.id) {
          await linkMemberToUser(db, githubId, user.id);
        }
        await db.auditLog.create({
          data: {
            actorId: null,
            action: 'auth.login.ok',
            targetType: 'user',
            targetId: user.id,
            outcome: 'ok',
          },
        });
        await cleanupExpiredSessions(db, now(), 100);
      },
      async signOut(message) {
        const userId =
          message &&
          typeof message === 'object' &&
          'session' in message &&
          message.session &&
          typeof message.session === 'object' &&
          'userId' in message.session &&
          typeof message.session.userId === 'string'
            ? message.session.userId
            : null;
        if (!userId) return;
        await db.auditLog.create({
          data: {
            action: 'auth.logout',
            targetType: 'user',
            targetId: userId,
            outcome: 'ok',
          },
        });
      },
    },
    pages: {
      signIn: '/login',
      error: '/denied',
    },
  };
}

export function createStudioAuth(deps: CreateStudioAuthDeps = {}) {
  const now = deps.now ?? (() => new Date());

  return NextAuth((request: NextRequest | undefined) => {
    const env = deps.env ?? readStudioAuthEnv();
    assertAuthRuntimeEnv(env);
    const db =
      deps.db ??
      createDb({
        url: env.databaseUrl,
      });
    return buildConfig(env, db, request, now);
  });
}