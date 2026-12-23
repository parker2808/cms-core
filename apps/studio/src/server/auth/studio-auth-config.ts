import type { LoggerInstance } from '@auth/core/types';
import type { NextRequest } from 'next/server';
import type { NextAuthConfig } from 'next-auth';
import GitHub from 'next-auth/providers/github';

import { deleteExpiredAuditIpRows } from '../audit/audit-ip-retention.ts';
import { appendAuditLog } from '../audit/audit-repository.ts';
import { getClientIp } from '../audit/client-ip.ts';
import { maybeAppendLoginDenied } from '../audit/login-denied.ts';
import { getAuditIpRetentionDb } from '../db/index.ts';
import { writeStructuredLog } from '../structured-log.ts';
import type { AuthDb } from './auth-db.ts';
import {
  sessionCookieName,
  sessionCookieOptions,
  type StudioAuthEnv,
} from './auth-env.ts';
import { SESSION_REFRESH_INTERVAL_MS, SESSION_SLIDING_MS } from './session-lifetime.ts';
import { cleanupExpiredSessions } from './session-service.ts';
import {
  linkMemberToUser,
  runOwnerRecoveryAndAllowlist,
} from './sign-in-policy.ts';
import { createStudioAdapter } from './studio-adapter.ts';
import { createStudioAuthLogger } from './studio-auth-logger.ts';
import { coarseUaLabel } from './ua-label.ts';

export type BuildStudioAuthConfigOptions = {
  logger?: LoggerInstance;
};

/** Auth.js config for Studio (shared by NextAuth runtime and offline @auth/core tests). */
export function buildStudioAuthConfig(
  env: StudioAuthEnv,
  db: AuthDb,
  request: NextRequest | undefined,
  now: () => Date,
  options: BuildStudioAuthConfigOptions = {},
): NextAuthConfig {
  const ua = coarseUaLabel(request?.headers.get('user-agent'));
  // Once per config: null off Vercel, without the trusted header, or with no request (P2-R54).
  const clientIp = getClientIp(request);
  const auditFailureLogger = options.logger ?? createStudioAuthLogger();

  return {
    secret: env.authSecret,
    debug: false,
    logger: options.logger ?? createStudioAuthLogger(),
    basePath: '/api/auth',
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
            await maybeAppendLoginDenied(db, githubId || 'unknown', now(), clientIp);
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
              clientIp,
            },
            githubId,
            login,
            now(),
          );
          if (!decision.allowed) {
            await maybeAppendLoginDenied(db, githubId, now(), clientIp);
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
          return { expires: session.expires };
        }
        const projects: Record<string, 'editor' | 'viewer'> = {};
        for (const assignment of member.projects) {
          if (assignment.role === 'editor' || assignment.role === 'viewer') {
            projects[assignment.projectId] = assignment.role;
          }
        }
        return {
          expires: session.expires,
          user: {
            name: session.user?.name ?? user.name ?? null,
            image: session.user?.image ?? user.image ?? null,
            memberId: member.id,
            role: member.role === 'owner' ? 'owner' : 'member',
            githubId: member.githubId,
            login: member.login,
            projects,
          },
        };
      },
    },
    events: {
      async signIn({ user, account }) {
        const githubId = String(account?.providerAccountId ?? '').trim();
        if (githubId && user.id) {
          await linkMemberToUser(db, githubId, user.id);
        }
        try {
          await appendAuditLog(db, {
            actorId: null,
            action: 'auth.login.ok',
            targetType: 'user',
            targetId: user.id,
            outcome: 'ok',
            clientIp,
          });
        } catch {
          auditFailureLogger.warn(
            'audit-append-failed' as Parameters<NonNullable<typeof options.logger>['warn']>[0],
          );
        }
        await cleanupExpiredSessions(db, now(), 100);
        try {
          // P2-R57: one bounded AuditIp retention batch per sign-in. Best effort: errors are
          // swallowed so they cannot fail sign-in. The await still adds the batch's DB time to
          // sign-in latency (the batch is capped at AUDIT_IP_DELETE_BATCH_MAX rows); a slow DB
          // call is not bounded by this try/catch.
          await deleteExpiredAuditIpRows(getAuditIpRetentionDb(db), now());
        } catch {
          // Fixed code only: no error text and no IP. The next sign-in retries.
          writeStructuredLog({
            level: 'warn',
            event: 'audit.ip.retention_failed',
            code: 'retention_failed',
          });
        }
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
        try {
          await appendAuditLog(db, {
            action: 'auth.logout',
            targetType: 'user',
            targetId: userId,
            outcome: 'ok',
            clientIp,
          });
        } catch {
          auditFailureLogger.warn(
            'audit-append-failed' as Parameters<NonNullable<typeof options.logger>['warn']>[0],
          );
        }
      },
    },
    pages: {
      signIn: '/login',
      error: '/denied',
    },
  };
}