import { StudioHandlerError, type StudioHandlerErrorCode } from '../projects/service-error.ts';

export const AUTHENTICATED_CACHE_CONTROL = 'no-store';

export type StudioApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION_ERROR'
  | 'CSRF_INVALID'
  | 'RATE_LIMITED'
  | 'METHOD_NOT_ALLOWED'
  | 'UNAVAILABLE';

export function studioJson(
  body: unknown,
  status: number,
  options?: { authenticated?: boolean },
): Response {
  const headers = new Headers({
    'content-type': 'application/json',
  });
  if (options?.authenticated) {
    headers.set('cache-control', AUTHENTICATED_CACHE_CONTROL);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function studioErrorResponse(
  code: StudioApiErrorCode,
  status: number,
  options?: { authenticated?: boolean },
): Response {
  return studioJson({ error: { code } }, status, options);
}

const HANDLER_ERROR_STATUS: Record<StudioHandlerErrorCode, number> = {
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  CONFLICT: 409,
  VALIDATION_ERROR: 422,
};

// Prisma P2034 and P2028, and TiDB 1205 (lock wait), 1213 (deadlock), 9007 (write conflict).
const BUSY_DB_CODES: ReadonlySet<string> = new Set(['P2028', 'P2034', '1205', '1213', '9007']);
const BUSY_CODE_MAX_DEPTH = 3;

// Reads only code, errno, meta and cause (P2010 and driver wrappers). Never a message.
function hasBusyDbCode(value: unknown, depth: number): boolean {
  if (depth > BUSY_CODE_MAX_DEPTH || typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  for (const field of [record.code, record.errno]) {
    if ((typeof field === 'string' || typeof field === 'number') && BUSY_DB_CODES.has(String(field))) {
      return true;
    }
  }
  return hasBusyDbCode(record.meta, depth + 1) || hasBusyDbCode(record.cause, depth + 1);
}

function isBusyDbError(error: unknown): boolean {
  try {
    return hasBusyDbCode(error, 0);
  } catch {
    return false;
  }
}

export function mapThrownHandlerError(error: unknown): Response {
  if (error instanceof StudioHandlerError) {
    const body =
      error.reason === null ? { code: error.code } : { code: error.code, reason: error.reason };
    return studioJson({ error: body }, HANDLER_ERROR_STATUS[error.code], { authenticated: true });
  }
  if (isBusyDbError(error)) {
    return studioJson({ error: { code: 'CONFLICT', reason: 'busy' } }, 409, { authenticated: true });
  }
  return studioErrorResponse('UNAVAILABLE', 500, { authenticated: true });
}