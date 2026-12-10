import type { z } from 'zod';

import { appendAuditLog } from '../audit/audit-repository.ts';
import { readStudioAuthEnv } from '../auth/auth-env.ts';
import type { AuthenticatedActor } from '../auth/policy.ts';
import type { Action, Resource } from '../auth/policy.ts';
import type { StudioDb } from '../db/index.ts';
import { getSharedStudioDb } from '../db/studio-db-singleton.ts';
import { writeStructuredLog } from '../structured-log.ts';
import {
  mapThrownHandlerError,
  studioErrorResponse,
  studioJson,
} from './api-response.ts';
import { shouldAppendCsrfRejectAudit } from './csrf-rate-limit.ts';
import { verifyCsrfForWriteRequest } from './csrf-verify.ts';
import { checkStudioWriteOrigin } from './origin-check.ts';
import { authorizeAction } from './permission-status.ts';
import { resolveRequestId } from './request-id.ts';
import { assertStrictRouteInputSchema } from './strict-input-schema.ts';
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
  mapHandlerError?: typeof mapThrownHandlerError;
};

export type DefineRouteConfig<TInput> = {
  action: Action;
  methods: readonly ('GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE')[];
  input: z.ZodType<TInput>;
  resolveResource: (input: TInput, request: StudioIncomingRequest) => Resource;
  handler: (ctx: RouteHandlerContext<TInput>) => Promise<unknown>;
};

function methodAllowsList(methods: readonly string[]): string {
  return methods.map((m) => m.toUpperCase()).join(', ');
}

async function readJsonBody(request: StudioIncomingRequest): Promise<unknown> {
  const contentLength = request.headers.get('content-length');
  if (contentLength) {
    const length = Number(contentLength);
    if (Number.isFinite(length) && length > MAX_JSON_BODY_BYTES) {
      throw new Error('payload_too_large');
    }
  }
  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf8') > MAX_JSON_BODY_BYTES) {
    throw new Error('payload_too_large');
  }
  if (raw.length === 0) {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('invalid_json');
  }
}

function validationErrorResponse(): Response {
  return studioErrorResponse('VALIDATION_ERROR', 422, { authenticated: true });
}

function payloadTooLargeResponse(): Response {
  return studioErrorResponse('VALIDATION_ERROR', 413, { authenticated: true });
}

export function defineRoute<TInput>(config: DefineRouteConfig<TInput>, deps: DefineRouteDeps = {}) {
  assertStrictRouteInputSchema(config.input, 'defineRoute');
  const env = readStudioAuthEnv();
  const studioOrigin = deps.studioOrigin ?? env.studioOrigin;
  const mapError = deps.mapHandlerError ?? mapThrownHandlerError;

  async function handle(request: StudioIncomingRequest): Promise<Response> {
    const started = Date.now();
    const logWrite = deps.logWrite ?? writeStructuredLog;
    const requestId = resolveRequestId(request);
    const method = request.method.toUpperCase();
    if (!config.methods.map((m) => m.toUpperCase()).includes(method)) {
      const response = studioErrorResponse('METHOD_NOT_ALLOWED', 405);
      response.headers.set('allow', methodAllowsList(config.methods));
      return response;
    }

    const now = deps.now?.() ?? new Date();
    const db = deps.db ?? getSharedStudioDb(env.databaseUrl);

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
        if (await shouldAppendCsrfRejectAudit(db, session.actor.memberId, now)) {
          await appendAuditLog(db, {
            actorId: session.actor.memberId,
            action: 'csrf.reject',
            outcome: 'denied',
            requestId,
          });
        }
      } catch {
        // audit failure does not open the request
      }
      return studioErrorResponse('CSRF_INVALID', 403, { authenticated: true });
    }

    let rawInput: unknown;
    try {
      const url = studioRequestUrl(request);
      if (method === 'GET' || method === 'HEAD') {
        rawInput = Object.fromEntries(url.searchParams.entries());
      } else {
        rawInput = await readJsonBody(request);
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'payload_too_large') {
        return payloadTooLargeResponse();
      }
      return validationErrorResponse();
    }

    const parsed = config.input.safeParse(rawInput);
    if (!parsed.success) {
      return validationErrorResponse();
    }

    let resource: Resource;
    try {
      resource = config.resolveResource(parsed.data, request);
    } catch {
      return studioErrorResponse('VALIDATION_ERROR', 422, { authenticated: true });
    }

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
    } catch {
      logWrite({
        level: 'error',
        event: 'studio.route.error',
        requestId,
        route: studioRequestUrl(request).pathname,
        actor: session.actor.memberId,
        ms: Date.now() - started,
        status: 500,
      });
      return mapError(new Error('handler_failed'));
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