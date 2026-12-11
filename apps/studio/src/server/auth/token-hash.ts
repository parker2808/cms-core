import { createHash } from 'node:crypto';

/** sha256 hex digest (64 chars) for session tokens at the DB boundary (P2-R19). */
export function hashSessionToken(plainToken: string): string {
  return createHash('sha256').update(plainToken, 'utf8').digest('hex');
}

export { generateCsrfToken, hashCsrfToken } from './csrf-token.ts';