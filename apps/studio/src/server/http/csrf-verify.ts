import { verifyCsrfTokenAgainstHash } from '../auth/csrf-token.ts';
import type { StudioIncomingRequest } from './studio-request.ts';

export const CSRF_HEADER = 'x-studio-csrf';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export type CsrfVerifyResult =
  | { ok: true; presentedToken: string }
  | { ok: false; code: 'csrf_missing' | 'csrf_invalid' | 'csrf_desync' };

export function readCsrfTokenFromRequest(request: StudioIncomingRequest): string | null {
  const header = request.headers.get(CSRF_HEADER)?.trim();
  if (header && header.length > 0) {
    return header;
  }
  return null;
}

export function verifyCsrfForWriteRequest(
  request: StudioIncomingRequest,
  sessionCsrfHash: string | null | undefined,
): CsrfVerifyResult {
  if (!WRITE_METHODS.has(request.method.toUpperCase())) {
    return { ok: true, presentedToken: '' };
  }
  const presented = readCsrfTokenFromRequest(request);
  if (!presented) {
    return { ok: false, code: 'csrf_missing' };
  }
  if (!sessionCsrfHash) {
    return { ok: false, code: 'csrf_desync' };
  }
  if (!verifyCsrfTokenAgainstHash(presented, sessionCsrfHash)) {
    return { ok: false, code: 'csrf_invalid' };
  }
  return { ok: true, presentedToken: presented };
}

export function verifyCsrfTokenParam(
  presentedToken: string | null | undefined,
  sessionCsrfHash: string | null | undefined,
): CsrfVerifyResult {
  if (!presentedToken) {
    return { ok: false, code: 'csrf_missing' };
  }
  if (!sessionCsrfHash) {
    return { ok: false, code: 'csrf_desync' };
  }
  if (!verifyCsrfTokenAgainstHash(presentedToken, sessionCsrfHash)) {
    return { ok: false, code: 'csrf_invalid' };
  }
  return { ok: true, presentedToken };
}