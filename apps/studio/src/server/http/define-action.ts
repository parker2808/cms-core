import type { z } from 'zod';

import { appendAuditLog } from '../audit/audit-repository.ts';
import { readStudioAuthEnv } from '../auth/auth-env.ts';
import type { AuthenticatedActor } from '../auth/policy.ts';
import type { Action, Resource } from '../auth/policy.ts';
import type { StudioDb } from '../db/index.ts';
import { writeStructuredLog } from '../structured-log.ts';
import { studioErrorResponse } from './api-response.ts';
import { readCookieValue } from './cookie-header.ts';
import { verifyCsrfTokenParam } from './csrf-verify.ts';
import { checkStudioWriteOrigin } from './origin-check.ts';
import { authorizeAction } from './permission-status.ts';
import { resolveRequestId } from './request-id.ts';
import { loadStudioSessionForRequest } from './studio-api-session.ts';
import type { StudioIncomingRequest } from './studio-request.ts';
import { studioRequestUrl } from './studio-request.ts';

export type ActionHandlerContext<TInput> = {
  input: TInput;
  actor: AuthenticatedActor;
  db: StudioDb;
  requestId: string;
};

export type DefineActionDeps = {
  db?: StudioDb;
  now?: () => Date;
  studioOrigin?: string | null;
  headersForTest?: Headers;
  logWrite?: typeof writeStructuredLog;
};

export type DefineActionConfig<TInput> = {
  action: Action;
  input: z.ZodType<TInput>;
  resolveResource: (input: TInput) => Resource;
  handler: (ctx: ActionHandlerContext<TInput>) => Promise<unknown>;
};

function syntheticRequestFromHeaders(headerStore: Headers): StudioIncomingRequest {
  const host = headerStore.get('host') ?? 'localhost';
  const proto = headerStore.get('x-forwarded-proto') ?? 'http';
  const url = `${proto}://${host}/server-action`;
  const request = new Request(url, { method: 'POST', headers: headerStore });
  return Object.assign(request, {
    nextUrl: studioRequestUrl(request),
    cookies: {
      get: (name: string) => {
        const value = readCookieValue(headerStore.get('cookie'), name);
        return value ? { value } : undefined;
      },
    },
  });
}

export function defineAction<TInput>(
  config: DefineActionConfig<TInput>,
  deps: DefineActionDeps = {},
) {
  const env = readStudioAuthEnv();
  const studioOrigin = deps.studioOrigin ?? env.studioOrigin;

  return async function studioServerAction(
    csrfOrForm: string | FormData,
    maybeInput?: TInput,
  ): Promise<unknown> {
    const started = Date.now();
    const headerStore = deps.headersForTest
      ? deps.headersForTest
      : new Headers(await import('next/headers').then((mod) => mod.headers()));
    const logWrite = deps.logWrite ?? writeStructuredLog;
    const request = syntheticRequestFromHeaders(headerStore);
    const requestId = resolveRequestId(request);
    const now = deps.now?.() ?? new Date();
    const db =
      deps.db ??
      (await import('../db/index.ts')).createDb({
        url: env.databaseUrl,
      });

    const origin = checkStudioWriteOrigin(request, studioOrigin);
    if (!origin.ok) {
      return studioErrorResponse('FORBIDDEN', 403, { authenticated: true });
    }

    const session = await loadStudioSessionForRequest(request, { db, now });
    if (!session.ok) {
      if (session.reason === 'db_error') {
        return studioErrorResponse('UNAVAILABLE', 503);
      }
      return studioErrorResponse('UNAUTHORIZED', 401);
    }

    let rawInput: unknown = maybeInput;
    const csrfToken =
      csrfOrForm instanceof FormData
        ? (() => {
            const fromField = csrfOrForm.get('_csrf');
            const inputField = csrfOrForm.get('input');
            rawInput =
              typeof inputField === 'string'
                ? JSON.parse(inputField)
                : Object.fromEntries(csrfOrForm);
            return typeof fromField === 'string' ? fromField : null;
          })()
        : csrfOrForm;

    const csrf = verifyCsrfTokenParam(csrfToken, session.csrfHash);
    if (!csrf.ok) {
      try {
        await appendAuditLog(db, {
          actorId: session.actor.memberId,
          action: 'csrf.reject',
          outcome: 'denied',
          requestId,
        });
      } catch {
        // ignore
      }
      return studioErrorResponse('CSRF_INVALID', 403, { authenticated: true });
    }

    const parsed = config.input.safeParse(rawInput ?? {});
    if (!parsed.success) {
      return studioErrorResponse('VALIDATION_ERROR', 422, { authenticated: true });
    }

    const resource = config.resolveResource(parsed.data);
    const denyStatus = authorizeAction(session.actor, config.action, resource);
    if (denyStatus !== null) {
      const code = denyStatus === 404 ? 'NOT_FOUND' : 'FORBIDDEN';
      return studioErrorResponse(code, denyStatus, { authenticated: true });
    }

    try {
      const result = await config.handler({
        input: parsed.data,
        actor: session.actor,
        db,
        requestId,
      });
      logWrite({
        level: 'info',
        event: 'studio.action.ok',
        requestId,
        route: 'server-action',
        actor: session.actor.memberId,
        ms: Date.now() - started,
        status: 200,
      });
      return result;
    } catch {
      logWrite({
        level: 'error',
        event: 'studio.action.error',
        requestId,
        route: 'server-action',
        actor: session.actor.memberId,
        ms: Date.now() - started,
        status: 500,
      });
      return studioErrorResponse('UNAVAILABLE', 500, { authenticated: true });
    }
  };
}