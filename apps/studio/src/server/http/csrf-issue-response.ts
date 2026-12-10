import {
  csrfCookieName,
  csrfCookieOptions,
  readStudioAuthEnv,
} from '../auth/auth-env.ts';
import { rotateCsrfForSession } from '../auth/csrf-session-service.ts';
import type { StudioDb } from '../db/index.ts';
import {
  AUTHENTICATED_CACHE_CONTROL,
  studioErrorResponse,
  studioJson,
} from './api-response.ts';
import { checkStudioWriteOrigin } from './origin-check.ts';
import { loadStudioSessionForRequest } from './studio-api-session.ts';
import type { StudioIncomingRequest } from './studio-request.ts';

export type IssueCsrfDeps = {
  db: StudioDb;
  now: Date;
  studioOrigin: string | null;
  requireWriteOrigin: boolean;
};

/** Issues or rotates CSRF for the current session (P2-R61 step 5, ADR-14). */
export async function buildCsrfIssueResponse(
  request: StudioIncomingRequest,
  deps: IssueCsrfDeps,
): Promise<Response> {
  if (deps.requireWriteOrigin) {
    const origin = checkStudioWriteOrigin(request, deps.studioOrigin);
    if (!origin.ok) {
      return studioErrorResponse('FORBIDDEN', 403, { authenticated: true });
    }
  }

  const session = await loadStudioSessionForRequest(request, { db: deps.db, now: deps.now });
  if (!session.ok) {
    if (session.reason === 'db_error') {
      return studioErrorResponse('UNAVAILABLE', 503);
    }
    return studioErrorResponse('UNAUTHORIZED', 401);
  }

  const issued = await rotateCsrfForSession(deps.db, session.sessionId);
  const response = studioJson({ token: issued.token }, 200, { authenticated: true });
  response.headers.set('cache-control', AUTHENTICATED_CACHE_CONTROL);
  const cookieOpts = csrfCookieOptions();
  const secureFlag = cookieOpts.secure ? '; Secure' : '';
  response.headers.append(
    'set-cookie',
    `${csrfCookieName()}=${encodeURIComponent(issued.token)}; Path=/; HttpOnly; SameSite=Lax${secureFlag}`,
  );
  return response;
}

export function readCsrfRouteDeps(): Omit<IssueCsrfDeps, 'db'> & { databaseUrl: string } {
  const env = readStudioAuthEnv();
  return {
    databaseUrl: env.databaseUrl,
    now: new Date(),
    studioOrigin: env.studioOrigin,
    requireWriteOrigin: false,
  };
}