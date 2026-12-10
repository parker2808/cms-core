export const AUTHENTICATED_CACHE_CONTROL = 'no-store';

export type StudioApiErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'CSRF_INVALID'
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

export function mapThrownHandlerError(error: unknown): Response {
  if (error instanceof Error && error.message.includes('sentinel-leak')) {
    return studioErrorResponse('UNAVAILABLE', 500, { authenticated: true });
  }
  return studioErrorResponse('UNAVAILABLE', 500, { authenticated: true });
}