import { createHash } from 'node:crypto';

/** sha256 hex digest (64 chars) for session tokens at the DB boundary (P2-R19). */
export function hashSessionToken(plainToken: string): string {
  return createHash('sha256').update(plainToken, 'utf8').digest('hex');
}

/** Placeholder until S2f sets per-session CSRF hashes (ADR-14). */
export const PLACEHOLDER_CSRF_HASH =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';