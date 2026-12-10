import { cache } from 'react';

import { sessionCookieName } from '../auth/auth-env.ts';
import type { AuthenticatedActor } from '../auth/policy.ts';
import { isSessionExpired } from '../auth/session-lifetime.ts';
import { hashSessionToken } from '../auth/token-hash.ts';
import type { StudioDb } from '../db/index.ts';
import { readCookieValue } from './cookie-header.ts';
import type { StudioIncomingRequest } from './studio-request.ts';
import { studioRequestUrl } from './studio-request.ts';

export type LoadedStudioSession =
  | {
      ok: true;
      actor: AuthenticatedActor;
      login: string;
      sessionId: string;
      csrfHash: string;
      sessionExpiresAt: Date;
    }
  | { ok: false; reason: 'no_session' | 'expired' | 'disabled' | 'db_error' };

type SessionLoadDeps = {
  db: StudioDb;
  now: Date;
};

function readSessionCookie(request: StudioIncomingRequest): string | null {
  if ('cookies' in request && typeof request.cookies?.get === 'function') {
    const fromCookies = request.cookies.get(sessionCookieName())?.value;
    if (fromCookies) return fromCookies;
  }
  return readCookieValue(request.headers.get('cookie'), sessionCookieName());
}

async function loadStudioSessionUncached(
  request: StudioIncomingRequest,
  deps: SessionLoadDeps,
): Promise<LoadedStudioSession> {
  const sessionToken = readSessionCookie(request);
  if (!sessionToken) {
    return { ok: false, reason: 'no_session' };
  }
  try {
    const tokenHash = hashSessionToken(sessionToken);
    const row = await deps.db.session.findUnique({
      where: { tokenHash },
    });
    if (!row) {
      return { ok: false, reason: 'no_session' };
    }
    if (isSessionExpired(deps.now, row)) {
      await deps.db.session.delete({ where: { id: row.id } }).catch(() => undefined);
      return { ok: false, reason: 'expired' };
    }
    const member = await deps.db.member.findUnique({
      where: { userId: row.userId },
      include: { projects: true },
    });
    if (!member) {
      return { ok: false, reason: 'no_session' };
    }
    if (member.status !== 'active') {
      return { ok: false, reason: 'disabled' };
    }
    const projects: Record<string, 'editor' | 'viewer'> = {};
    for (const assignment of member.projects) {
      if (assignment.role === 'editor' || assignment.role === 'viewer') {
        projects[assignment.projectId] = assignment.role;
      }
    }
    const role = member.role === 'owner' ? 'owner' : 'member';
    return {
      ok: true,
      actor: {
        memberId: member.id,
        role,
        projects,
      },
      login: member.login,
      sessionId: row.id,
      csrfHash: row.csrfHash,
      sessionExpiresAt: row.expires,
    };
  } catch {
    return { ok: false, reason: 'db_error' };
  }
}

const loadForRequestCache = cache(
  async (cacheKey: string, request: StudioIncomingRequest, deps: SessionLoadDeps) => {
    void cacheKey;
    return loadStudioSessionUncached(request, deps);
  },
);

/** Memoized per React request (P2-R23). */
export async function loadStudioSessionForRequest(
  request: StudioIncomingRequest,
  deps: SessionLoadDeps,
): Promise<LoadedStudioSession> {
  const pathname = studioRequestUrl(request).pathname;
  const cacheKey = `${request.method}:${pathname}`;
  return loadForRequestCache(cacheKey, request, deps);
}