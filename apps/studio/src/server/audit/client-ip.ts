import type { NextRequest } from 'next/server';

/**
 * Trusted platform header for client IP (P2-R54). Verify the name in spike S2h.
 * Do not use x-forwarded-for or other client-controlled values.
 */
export const VERCEL_TRUSTED_CLIENT_IP_HEADER = 'x-vercel-forwarded-for';

export type ClientIpEnv = {
  vercel?: string | undefined;
};

/**
 * Returns normalized IP only on Vercel; null locally and in tests (P2-R54).
 */
export function getClientIp(
  request: NextRequest | undefined,
  env: ClientIpEnv = { vercel: process.env.VERCEL },
): string | null {
  if (!env.vercel) {
    return null;
  }
  const raw = request?.headers.get(VERCEL_TRUSTED_CLIENT_IP_HEADER)?.trim();
  if (!raw) return null;
  const first = raw.split(',')[0]?.trim();
  return first && first.length > 0 ? first : null;
}