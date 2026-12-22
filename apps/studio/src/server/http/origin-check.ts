import type { StudioIncomingRequest } from './studio-request.ts';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export type OriginCheckResult =
  | { ok: true }
  | { ok: false; code: 'origin_missing' | 'origin_mismatch' | 'fetch_site_cross' };

export function checkStudioWriteOrigin(
  request: StudioIncomingRequest,
  configuredOrigin: string | null,
): OriginCheckResult {
  if (!WRITE_METHODS.has(request.method.toUpperCase())) {
    return { ok: true };
  }
  if (!configuredOrigin) {
    return { ok: false, code: 'origin_missing' };
  }
  const origin = request.headers.get('origin');
  if (!origin) {
    return { ok: false, code: 'origin_missing' };
  }
  if (origin !== configuredOrigin) {
    return { ok: false, code: 'origin_mismatch' };
  }
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') {
    return { ok: false, code: 'fetch_site_cross' };
  }
  return { ok: true };
}

/**
 * CSRF bootstrap/refresh routes (ADR-14). POST always requires Origin.
 * GET may omit Origin only when Sec-Fetch-Site is exactly `same-origin` (browsers omit Origin on
 * same-origin GET; page script cannot set Sec-Fetch-Site). This GET can still issue a token and
 * write Session.csrfHash when the cookie is absent. Any present Origin must equal the configured origin, and
 * Sec-Fetch-Site, if present, must be `same-origin`.
 */
export function checkStudioCsrfRouteOrigin(
  request: StudioIncomingRequest,
  configuredOrigin: string | null,
): OriginCheckResult {
  if (!configuredOrigin) {
    return { ok: false, code: 'origin_missing' };
  }
  const origin = request.headers.get('origin');
  if (origin === null) {
    const sameOriginGet =
      request.method.toUpperCase() === 'GET' &&
      request.headers.get('sec-fetch-site') === 'same-origin';
    return sameOriginGet ? { ok: true } : { ok: false, code: 'origin_missing' };
  }
  if (origin !== configuredOrigin) {
    return { ok: false, code: 'origin_mismatch' };
  }
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') {
    return { ok: false, code: 'fetch_site_cross' };
  }
  return { ok: true };
}