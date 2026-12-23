/** Login page state from the URL, and the sign-in return path. Pure: no next/*, no DOM. */

export type LoginUrlState = 'idle' | 'cancelled' | 'expired' | 'unavailable';

const FALLBACK_PATH = '/';
const MAX_RETURN_PATH_LENGTH = 2048;
const RESOLVE_BASE = 'https://studio.invalid';

/**
 * Returns `value` when it is a same-origin path, otherwise "/".
 * Input shape is checked first; the resolved URL is checked again on output.
 */
export function safeReturnPath(value: unknown): string {
  if (typeof value !== 'string') return FALLBACK_PATH;
  if (value.length === 0 || value.length > MAX_RETURN_PATH_LENGTH) return FALLBACK_PATH;
  if (!hasSafePathShape(value)) return FALLBACK_PATH;
  if (!resolvesSameOrigin(value)) return FALLBACK_PATH;
  return value;
}

function hasSafePathShape(value: string): boolean {
  if (!value.startsWith('/')) return false;
  if (value.includes('//')) return false;
  if (value.includes('\\')) return false;
  if (value.includes('%') || value.includes(':') || value.includes('@')) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

function resolvesSameOrigin(value: string): boolean {
  try {
    const resolved = new URL(value, RESOLVE_BASE);
    return resolved.origin === RESOLVE_BASE && !resolved.pathname.startsWith('//');
  } catch {
    return false;
  }
}

/** Maps the login page's search params to a state. Never returns or echoes a param value. */
export function loginStateFromQuery(query: { error?: unknown; reason?: unknown }): LoginUrlState {
  if (query.error !== undefined) {
    return query.error === 'OAuthCallbackError' ? 'cancelled' : 'unavailable';
  }
  if (query.reason === 'expired') return 'expired';
  return 'idle';
}

export type LoginPageDecision =
  | { kind: 'redirect'; to: string }
  | { kind: 'render'; state: LoginUrlState; callbackUrl: string };

/**
 * Login page decision. `returnTo` is the only return parameter. A signed-in visitor goes to the safe
 * path; anyone else gets the derived state and the safe path, never the raw query values.
 * Lives here, not in a 'use client' module, so the server page can call it.
 */
export function decideLoginPage(input: {
  query: { error?: unknown; reason?: unknown; returnTo?: unknown; [name: string]: unknown };
  signedIn: boolean;
}): LoginPageDecision {
  const callbackUrl = safeReturnPath(input.query.returnTo);
  if (input.signedIn) return { kind: 'redirect', to: callbackUrl };
  return { kind: 'render', state: loginStateFromQuery(input.query), callbackUrl };
}
