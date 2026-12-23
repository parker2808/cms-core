import type { z } from 'zod';

import { appendAuditLog } from '../audit/audit-repository.ts';
import { getClientIp } from '../audit/client-ip.ts';
import { readStudioAuthEnv } from '../auth/auth-env.ts';
import type { AuthenticatedActor } from '../auth/policy.ts';
import type { Action, Resource } from '../auth/policy.ts';
import type { StudioDb } from '../db/index.ts';
import { getSharedStudioDb } from '../db/studio-db-singleton.ts';
import { writeStructuredLog } from '../structured-log.ts';
import { denyActionProjectMembership } from './action-project-guard.ts';
import { actionFailure, actionSuccess } from './action-result.ts';
import { readCookieValue } from './cookie-header.ts';
import { shouldAppendCsrfRejectAudit } from './csrf-rate-limit.ts';
import { verifyCsrfTokenParam } from './csrf-verify.ts';
import { checkStudioWriteOrigin } from './origin-check.ts';
import { authorizeAction } from './permission-status.ts';
import { resolveRequestId } from './request-id.ts';
import { assertStrictRouteInputSchema } from './strict-input-schema.ts';
import { loadStudioSessionForRequest } from './studio-api-session.ts';
import type { StudioIncomingRequest } from './studio-request.ts';
import { studioRequestUrl } from './studio-request.ts';

const MAX_ACTION_JSON_BYTES = 64 * 1024;

export type ActionHandlerContext<TInput> = {
  input: TInput;
  actor: AuthenticatedActor;
  db: StudioDb;
  requestId: string;
  /** From getClientIp on the same request headers the route wrapper reads (P2-R54). */
  clientIp: string | null;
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

function parseActionJsonInput(raw: string): unknown {
  if (Buffer.byteLength(raw, 'utf8') > MAX_ACTION_JSON_BYTES) {
    throw new Error('payload_too_large');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('invalid_json');
  }
}

// Returns the string fields without `_csrf`, or null when the form cannot map to one action input.
// Next's own `$ACTION_*` keys are skipped after the type check, so a File under that prefix still fails.
function formDataFieldsWithoutCsrf(form: FormData): Record<string, string> | null {
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [key, value] of form.entries()) {
    if (typeof value !== 'string') {
      return null;
    }
    if (key.startsWith('$ACTION_')) {
      continue;
    }
    if (key === '__proto__' || seen.has(key)) {
      return null;
    }
    seen.add(key);
    if (key !== '_csrf') {
      out[key] = value;
    }
  }
  if (Object.hasOwn(out, 'input') && Object.keys(out).length > 1) {
    return null;
  }
  return out;
}

export function defineAction<TInput>(
  config: DefineActionConfig<TInput>,
  deps: DefineActionDeps = {},
) {
  assertStrictRouteInputSchema(config.input, 'defineAction');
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
    const clientIp = getClientIp(request);
    const requestId = resolveRequestId(request);
    const now = deps.now?.() ?? new Date();
    const db = deps.db ?? getSharedStudioDb(env.databaseUrl);

    const session = await loadStudioSessionForRequest(request, { db, now });
    if (!session.ok) {
      if (session.reason === 'db_error') {
        return actionFailure('UNAVAILABLE', requestId);
      }
      return actionFailure('UNAUTHORIZED', requestId);
    }

    const origin = checkStudioWriteOrigin(request, studioOrigin);
    if (!origin.ok) {
      return actionFailure('FORBIDDEN', requestId);
    }

    let rawInput: unknown = maybeInput;
    let csrfToken: string | null;
    let formFieldsValid = true;
    if (csrfOrForm instanceof FormData) {
      const fromField = csrfOrForm.get('_csrf');
      csrfToken = typeof fromField === 'string' ? fromField : null;
      const fields = formDataFieldsWithoutCsrf(csrfOrForm);
      if (fields === null) {
        formFieldsValid = false;
      } else if (Object.hasOwn(fields, 'input')) {
        try {
          rawInput = parseActionJsonInput(fields.input ?? '');
        } catch {
          return actionFailure('VALIDATION_ERROR', requestId);
        }
      } else {
        rawInput = fields;
      }
    } else {
      csrfToken = csrfOrForm;
    }

    const csrf = verifyCsrfTokenParam(csrfToken, session.csrfHash);
    if (!csrf.ok) {
      try {
        if (await shouldAppendCsrfRejectAudit(db, session.actor.memberId, now)) {
          await appendAuditLog(db, {
            actorId: session.actor.memberId,
            action: 'csrf.reject',
            outcome: 'denied',
            requestId,
            clientIp,
          });
        }
      } catch {
        // ignore
      }
      return actionFailure('CSRF_INVALID', requestId);
    }

    if (!formFieldsValid) {
      return actionFailure('VALIDATION_ERROR', requestId);
    }

    const parsed = config.input.safeParse(rawInput ?? {});
    if (!parsed.success) {
      return actionFailure('VALIDATION_ERROR', requestId);
    }

    const projectDeny = denyActionProjectMembership(session.actor, parsed.data);
    if (projectDeny !== null) {
      return actionFailure('NOT_FOUND', requestId);
    }

    let resource: Resource;
    try {
      resource = config.resolveResource(parsed.data);
    } catch {
      return actionFailure('VALIDATION_ERROR', requestId);
    }

    const denyStatus = authorizeAction(session.actor, config.action, resource);
    if (denyStatus !== null) {
      const code = denyStatus === 404 ? 'NOT_FOUND' : 'FORBIDDEN';
      return actionFailure(code, requestId);
    }

    try {
      const result = await config.handler({
        input: parsed.data,
        actor: session.actor,
        db,
        requestId,
        clientIp,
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
      return actionSuccess(result);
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
      return actionFailure('UNAVAILABLE', requestId);
    }
  };
}