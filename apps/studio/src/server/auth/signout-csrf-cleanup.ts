import { formatClearCsrfCookie } from '../http/csrf-cookie.ts';

/** Appends CSRF clear cookie on Auth.js sign-out (P2-R41 lifecycle). */
export function applySignOutCsrfCookieCleanup(response: Response, requestUrl: string): void {
  const path = new URL(requestUrl).pathname;
  if (path.endsWith('/signout')) {
    response.headers.append('set-cookie', formatClearCsrfCookie());
  }
}