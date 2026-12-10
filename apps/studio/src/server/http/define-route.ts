import type { z } from 'zod';

import { appendAuditLog } from '../audit/audit-repository.ts';
import { readStudioAuthEnv } from '../auth/auth-env.ts';
import type { AuthenticatedActor } from '../auth/policy.ts';
import type { Action, Resource } from '../auth/policy.ts';
import type { StudioDb } from '../db/index.ts';
import { writeStructuredLog } from '../structured-log.ts';
import {
  mapThrownHandlerError,
  studioErrorResponse,
  studioJson,
} from './api-response.ts';
import { verifyCsrfForWriteRequest } from './csrf-verify.ts';
import { checkStudioWriteOrigin } from './origin-check.ts';
import { authorizeAction } from './permission-status.ts';
import { resolveRequestId } from './request-id.ts';
import { loadStudioSessionForRequest } from './studio-api-session.ts';
import type { StudioIncomingRequest } from './studio-request.ts';
import { studioRequestUrl } from './studio-request.ts';

const MAX_JSON_BODY_BYTES = 64 * 1024;

export type RouteHandlerContext<TInput> = {
  input: TInput;
  actor: AuthenticatedActor;
  db: StudioDb;
  requestId: string;
  request: StudioIncomingRequest;
};

export type DefineRouteDeps = {
  db?: StudioDb;
  now?: () => Date;
  studioOrigin?: string | null;
  logWrite?: typeof writeStructuredLog;
};

export type DefineRouteConfig<TInput> = {
  action: Action;
  methods: readonly ('GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE')[];
  input: z.ZodType<TInput>;
  resolveResource: (input: TInput, request: StudioIncomingRequest) => Resource;
  handler: (ctx: RouteHandlerContext<TInput>) => Promise<unknown>;
};

async function readJsonBody(request: StudioIncomingRequest): Promise<unknown> {
  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_JSON_BODY_BYTES) {
    throw new Error('body too large');
  }
  if (raw.length === 0) {
    return {};
  }
  return JSON.parse(raw);
}

function zodErrorResponse(): Response {
  return studioErrorResponse('VALIDATION_ERROR', 422, { authenticated: true });
}

export function defineRoute<TInput>(config: DefineRouteConfig<TInput>, deps: DefineRouteDeps = {}) {
  const env = readStudioAuthEnv();
  const studioOrigin = deps.studioOrigin ?? env.studioOrigin;

  async function handle(request: StudioIncomingRequest): Promise<Response> {
    const started = Date.now();
    const logWrite = deps.logWrite ?? writeStructuredLog;
    const requestId = resolveRequestId(request);
    const method = request.method.toUpperCase();
    if (!config.methods.map((m) => m.toUpperCase()).includes(method)) {
      return studioErrorResponse('METHOD_NOT_ALLOWED', 405);
    }

    const now = deps.now?.() ?? new Date();
    const db =
      deps.db ??
      (await import('../db/index.ts')).createDb({
        url: env.databaseUrl,
      });

    const session = await loadStudioSessionForRequest(request, { db, now });
    if (!session.ok) {
      if (session.reason === 'db_error') {
        return studioErrorResponse('UNAVAILABLE', 503);
      }
      return studioErrorResponse('UNAUTHORIZED', 401);
    }

    const origin = checkStudioWriteOrigin(request, studioOrigin);
    if (!origin.ok) {
      return studioErrorResponse('FORBIDDEN', 403, { authenticated: true });
    }

    const csrf = verifyCsrfForWriteRequest(request, session.csrfHash);
    if (!csrf.ok) {
      try {
        await appendAuditLog(db, {
          actorId: session.actor.memberId,
          action: 'csrf.reject',
          outcome: 'denied',
          requestId,
        });
      } catch {
        // audit failure does not open the request
      }
      return studioErrorResponse('CSRF_INVALID', 403, { authenticated: true });
    }

    let rawInput: unknown;
    try {
      const url = studioRequestUrl(request);
      if (method === 'GET' || method === 'HEAD') {
        const params = Object.fromEntries(url.searchParams.entries());
        rawInput = params;
      } else {
        rawInput = await readJsonBody(request);
      }
    } catch {
      return zodErrorResponse();
    }

    const parsed = config.input.safeParse(rawInput);
    if (!parsed.success) {
      return zodErrorResponse();
    }

    const resource = config.resolveResource(parsed.data, request);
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
        request,
      });
      logWrite({
        level: 'info',
        event: 'studio.route.ok',
        requestId,
        route: studioRequestUrl(request).pathname,
        actor: session.actor.memberId,
        ms: Date.now() - started,
        status: 200,
      });
      return studioJson(result ?? { ok: true }, 200, { authenticated: true });
    } catch (error) {
      logWrite({
        level: 'error',
        event: 'studio.route.error',
        requestId,
        route: studioRequestUrl(request).pathname,
        actor: session.actor.memberId,
        ms: Date.now() - started,
        status: 500,
      });
      return mapThrownHandlerError(error);
    }
  }

  return {
    GET: handle,
    POST: handle,
    PUT: handle,
    PATCH: handle,
    DELETE: handle,
  };
}