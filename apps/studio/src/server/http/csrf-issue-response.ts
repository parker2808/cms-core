import { appendAuditLog } from '../audit/audit-repository.ts';
import { getClientIp } from '../audit/client-ip.ts';
import { readStudioAuthEnv } from '../auth/auth-env.ts';
import { rotateCsrfForSession } from '../auth/csrf-session-service.ts';
import { verifyCsrfTokenAgainstHash } from '../auth/csrf-token.ts';
import type { StudioDb } from '../db/index.ts';
import {
  AUTHENTICATED_CACHE_CONTROL,
  studioErrorResponse,
  studioJson,
} from './api-response.ts';
import { readCookieValue } from './cookie-header.ts';
import {
  formatClearCsrfCookie,
  formatCsrfSetCookie,
  readCsrfCookieFromRequest,
} from './csrf-cookie.ts';
import { consumeCsrfRefreshSlot } from './csrf-rate-limit.ts';
import { checkStudioCsrfRouteOrigin } from './origin-check.ts';
import { loadStudioSessionForRequest } from './studio-api-session.ts';
import type { StudioIncomingRequest } from './studio-request.ts';

export type IssueCsrfMode = 'bootstrap' | 'refresh';

export type IssueCsrfDeps = {
  db: StudioDb;
  now: Date;
  studioOrigin: string | null;
  mode: IssueCsrfMode;
};

function readRequestCookie(request: StudioIncomingRequest, name: string): string | undefined {
  if ('cookies' in request && typeof request.cookies?.get === 'function') {
    return request.cookies.get(name)?.value;
  }
  return readCookieValue(request.headers.get('cookie'), name) ?? undefined;
}

/**
 * GET bootstrap (no rotate when cookie matches hash) or POST desync refresh (rotate once).
 * P2-R45: matching cookie returns token without DB write.
 */
export async function buildCsrfIssueResponse(
  request: StudioIncomingRequest,
  deps: IssueCsrfDeps,
): Promise<Response> {
  const origin = checkStudioCsrfRouteOrigin(request, deps.studioOrigin);
  if (!origin.ok) {
    return studioErrorResponse('FORBIDDEN', 403, { authenticated: true });
  }

  const session = await loadStudioSessionForRequest(request, { db: deps.db, now: deps.now });
  if (!session.ok) {
    if (session.reason === 'db_error') {
      return studioErrorResponse('UNAVAILABLE', 503);
    }
    const response = studioErrorResponse('UNAUTHORIZED', 401);
    response.headers.append('set-cookie', formatClearCsrfCookie());
    return response;
  }

  const cookieToken = readCsrfCookieFromRequest((name) => readRequestCookie(request, name));

  if (deps.mode === 'bootstrap') {
    if (
      cookieToken &&
      session.csrfHash &&
      verifyCsrfTokenAgainstHash(cookieToken, session.csrfHash)
    ) {
      const response = studioJson({ token: cookieToken }, 200, { authenticated: true });
      response.headers.set('cache-control', AUTHENTICATED_CACHE_CONTROL);
      response.headers.append(
        'set-cookie',
        formatCsrfSetCookie(cookieToken, session.sessionExpiresAt, deps.now),
      );
      return response;
    }
    if (cookieToken && session.csrfHash) {
      return studioErrorResponse('CSRF_INVALID', 403, { authenticated: true });
    }
  }

  const allowed = await consumeCsrfRefreshSlot(deps.db, session.actor.memberId, deps.now).catch(() => null);
  if (allowed === null) return studioErrorResponse('UNAVAILABLE', 503, { authenticated: true });
  if (!allowed) return studioErrorResponse('RATE_LIMITED', 429, { authenticated: true });

  let issued;
  try {
    issued = await deps.db.$transaction(async (tx) => {
      const rotated = await rotateCsrfForSession(tx, session.sessionId);
      await appendAuditLog(tx, {
        action: 'csrf.refresh',
        outcome: 'ok',
        actorId: session.actor.memberId,
        actorLogin: session.login,
        targetType: 'session',
        targetId: session.sessionId,
        clientIp: getClientIp(request),
      });
      return rotated;
    });
  } catch {
    return studioErrorResponse('UNAVAILABLE', 503, { authenticated: true });
  }

  const response = studioJson({ token: issued.token }, 200, { authenticated: true });
  response.headers.set('cache-control', AUTHENTICATED_CACHE_CONTROL);
  response.headers.append(
    'set-cookie',
    formatCsrfSetCookie(issued.token, session.sessionExpiresAt, deps.now),
  );
  return response;
}

export function readCsrfRouteDeps(): { studioOrigin: string | null; databaseUrl: string } {
  const env = readStudioAuthEnv();
  return {
    studioOrigin: env.studioOrigin,
    databaseUrl: env.databaseUrl,
  };
}