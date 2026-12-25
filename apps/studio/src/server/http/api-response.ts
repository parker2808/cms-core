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
  UNAVAILABLE: 503,
  RATE_LIMITED: 429,
};

// Prisma P2034 and P2028, and TiDB 1205 (lock wait), 1213 (deadlock), 9007 (write conflict).
const BUSY_DB_CODES: ReadonlySet<string> = new Set(['P2028', 'P2034', '1205', '1213', '9007']);
// S5 P7: the busy codes a publish retries once. P2028 is left out: a lock wait that outlived the
// transaction timeout would only wait again.
const RETRYABLE_DB_CODES: ReadonlySet<string> = new Set(['P2034', '1205', '1213', '9007']);
// error(0) -> meta(1) -> driverAdapterError(2) -> cause(3). Deeper values are not read.
const BUSY_CODE_MAX_DEPTH = 3;

// Prisma 7.10.1 with @prisma/adapter-mariadb 7.10.1 wraps the driver error: a raw query throws
// P2010 and an ORM query P2039 (P2034 for TiDB 1213). The driver code sits in
// meta.driverAdapterError.cause as `originalCode` (a string on every adapter error) and, for
// kind "mysql" only, as `code` (a number). Reads only code, errno, originalCode and the three
// nesting keys. Never a message or SQL.
function hasDbCode(value: unknown, depth: number, codes: ReadonlySet<string>): boolean {
  if (depth > BUSY_CODE_MAX_DEPTH || typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  for (const field of [record.code, record.errno, record.originalCode]) {
    if ((typeof field === 'string' || typeof field === 'number') && codes.has(String(field))) {
      return true;
    }
  }
  return (
    hasDbCode(record.meta, depth + 1, codes) ||
    hasDbCode(record.driverAdapterError, depth + 1, codes) ||
    hasDbCode(record.cause, depth + 1, codes)
  );
}

/** A busy database error, answered as 409 busy (S5 P7 exports it for the publish service). */
export function isBusyDbError(error: unknown): boolean {
  try {
    return hasDbCode(error, 0, BUSY_DB_CODES);
  } catch {
    return false;
  }
}

/** A busy error a publish retries once (never P2028). */
export function isRetryableBusyDbError(error: unknown): boolean {
  try {
    return hasDbCode(error, 0, RETRYABLE_DB_CODES);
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