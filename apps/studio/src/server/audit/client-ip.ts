import type { NextRequest } from 'next/server';

/**
 * Trusted platform header for client IP (P2-R54). Verify the name in spike S2h.
 * Do not use x-forwarded-for or other client-controlled values.
 */
export const VERCEL_TRUSTED_CLIENT_IP_HEADER = 'x-vercel-forwarded-for';

export type ClientIpEnv = {
  vercel?: string | undefined;
};

/** Only a non-empty VERCEL that is not "0" or "false" counts as on-Vercel. */
export function isVercelRuntime(env: ClientIpEnv = { vercel: process.env.VERCEL }): boolean {
  const raw = env.vercel?.trim();
  if (!raw) return false;
  const lower = raw.toLowerCase();
  if (lower === '0' || lower === 'false') return false;
  return true;
}

/**
 * Returns a single client IP only on Vercel. Rejects list-shaped header values (comma-separated).
 * Null locally and in tests (P2-R54).
 */
export function getClientIp(
  request: NextRequest | undefined,
  env: ClientIpEnv = { vercel: process.env.VERCEL },
): string | null {
  if (!isVercelRuntime(env)) {
    return null;
  }
  const raw = request?.headers.get(VERCEL_TRUSTED_CLIENT_IP_HEADER)?.trim();
  if (!raw || raw.includes(',')) return null;
  return raw.length > 0 ? raw : null;
}