import type { z } from 'zod';

import { appendAuditLog } from '../audit/audit-repository.ts';
import { getClientIp } from '../audit/client-ip.ts';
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
import {
  assertRouteStructuredInputSchema,
  type RouteResolveParts,
  type RouteStructuredInput,
} from './route-structured-input.ts';
import { loadStudioSessionForRequest } from './studio-api-session.ts';
import type { StudioIncomingRequest } from './studio-request.ts';
import { studioRequestUrl } from './studio-request.ts';

const MAX_JSON_BODY_BYTES = 64 * 1024;

export type RouteHandlerContext<TInput extends RouteStructuredInput> = {
  input: TInput;
  actor: AuthenticatedActor;
  db: StudioDb;
  requestId: string;
  request: StudioIncomingRequest;
};

/** Next 16 App Router second argument: dynamic segments arrive as a Promise. */
export type RouteContext = {
  params: Promise<Record<string, string>>;
};

export type RouteResolveDeps = {
  db: StudioDb;
};

export type DefineRouteDeps = {
  db?: StudioDb;
  now?: () => Date;
  studioOrigin?: string | null;
  logWrite?: typeof writeStructuredLog;
  mapHandlerError?: typeof mapThrownHandlerError;
};

export type DefineRouteConfig<TInput extends RouteStructuredInput> = {
  action: Action;
  methods: readonly ('GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE')[];
  /** The status of a successful handler result. Defaults to 200; S5 P9b publish creates a release and answers 201. */
  successStatus?: 200 | 201;
  input: z.ZodType<TInput>;
  resolveResource: (
    parts: RouteResolveParts<TInput>,
    deps: RouteResolveDeps,
  ) => Resource | Promise<Resource>;
  handler: (ctx: RouteHandlerContext<TInput>) => Promise<unknown>;
};

function methodAllowsList(methods: readonly string[]): string {
  return methods.map((m) => m.toUpperCase()).join(', ');
}

async function readRouteParams(
  context: RouteContext | undefined,
): Promise<Record<string, string>> {
  const params = await context?.params;
  if (!params || typeof params !== 'object') {
    return {};
  }
  return params;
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

export function defineRoute<TInput extends RouteStructuredInput>(
  config: DefineRouteConfig<TInput>,
  deps: DefineRouteDeps = {},
) {
  assertRouteStructuredInputSchema(config.input, 'defineRoute');
  const env = readStudioAuthEnv();
  const studioOrigin = deps.studioOrigin ?? env.studioOrigin;
  const mapError = deps.mapHandlerError ?? mapThrownHandlerError;

  async function handle(
    request: StudioIncomingRequest,
    context?: RouteContext,
  ): Promise<Response> {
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
            clientIp: getClientIp(request),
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
      const query = Object.fromEntries(url.searchParams.entries());
      const params = await readRouteParams(context);
      if (method === 'GET' || method === 'HEAD') {
        rawInput = { query, params, body: {} };
      } else {
        const body = await readJsonBody(request);
        rawInput = { query, params, body };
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

    let pendingResource: Resource | Promise<Resource>;
    try {
      const resolveParts: RouteResolveParts<TInput> = {
        query: parsed.data.query,
        params: parsed.data.params,
      } as RouteResolveParts<TInput>;
      pendingResource = config.resolveResource(resolveParts, { db });
    } catch {
      // A synchronous throw is a bad request (422), as before.
      return studioErrorResponse('VALIDATION_ERROR', 422, { authenticated: true });
    }

    let resource: Resource;
    try {
      resource = await pendingResource;
    } catch {
      // A rejected promise (e.g. the DB) is a dependency failure (503); the handler never runs.
      return studioErrorResponse('UNAVAILABLE', 503, { authenticated: true });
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
        status: config.successStatus ?? 200,
      });
      return studioJson(result ?? { ok: true }, config.successStatus ?? 200, { authenticated: true });
    } catch (error) {
      const response = mapError(error);
      logWrite({
        level: 'error',
        event: 'studio.route.error',
        requestId,
        route: studioRequestUrl(request).pathname,
        actor: session.actor.memberId,
        ms: Date.now() - started,
        status: response.status,
      });
      return response;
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