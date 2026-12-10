import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 32 CSPRNG bytes, base64url (ADR-14). */
export function generateCsrfToken(): string {
  return randomBytes(32).toString('base64url');
}

/** sha256 hex digest (64 chars) for CSRF tokens at the DB boundary (P2-R41). */
export function hashCsrfToken(plainToken: string): string {
  return createHash('sha256').update(plainToken, 'utf8').digest('hex');
}

/** Constant-time hex compare; false when lengths differ (tested). */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

export function verifyCsrfTokenAgainstHash(
  presentedToken: string,
  storedHash: string,
): boolean {
  if (!presentedToken || !storedHash) {
    return false;
  }
  const presentedHash = hashCsrfToken(presentedToken);
  return timingSafeEqualHex(presentedHash, storedHash);
}