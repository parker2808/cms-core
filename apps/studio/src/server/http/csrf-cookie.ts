import {
  csrfCookieName,
  csrfCookieOptions,
  type SessionCookieEnv,
} from '../auth/auth-env.ts';

function secureSuffix(opts: { secure: boolean }): string {
  return opts.secure ? '; Secure' : '';
}

export function formatCsrfSetCookie(
  token: string,
  sessionExpiresAt: Date,
  now: Date,
  env: SessionCookieEnv = {},
): string {
  const name = csrfCookieName(env);
  const opts = csrfCookieOptions(env);
  const maxAgeSec = Math.max(0, Math.floor((sessionExpiresAt.getTime() - now.getTime()) / 1000));
  const expires = sessionExpiresAt.toUTCString();
  return `${name}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}; Expires=${expires}${secureSuffix(opts)}`;
}

export function formatClearCsrfCookie(env: SessionCookieEnv = {}): string {
  const name = csrfCookieName(env);
  const opts = csrfCookieOptions(env);
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secureSuffix(opts)}`;
}

export function readCsrfCookieFromRequest(
  readCookie: (name: string) => string | undefined,
): string | null {
  const raw = readCookie(csrfCookieName());
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}