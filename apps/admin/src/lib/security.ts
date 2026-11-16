import { createHash, timingSafeEqual } from 'node:crypto';

const unsafeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const allowedPath = /^(?:auth\/(?:login|logout|session)|admin\/pages(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?(?:\/(?:draft|versions(?:\/\d+)?|publish|restore|preview))?|public\/pages\/[a-z0-9]+(?:-[a-z0-9]+)*)$/;

export function permittedPath(parts: string[]): string | null {
  const path = parts.join('/');
  if (!allowedPath.test(path) || parts.some((part) => part === '.' || part === '..')) return null;
  return path;
}

function equal(left: string, right: string): boolean {
  const first = createHash('sha256').update(left).digest();
  const second = createHash('sha256').update(right).digest();
  return timingSafeEqual(first, second);
}

export function allowedRequest(request: Request, canonicalOrigin: string, csrfCookie?: string): boolean {
  const origin = request.headers.get('origin');
  if (origin && origin !== canonicalOrigin) return false;
  if (!unsafeMethods.has(request.method)) return true;
  if (origin !== canonicalOrigin) return false;
  const token = request.headers.get('x-cms-csrf');
  return Boolean(csrfCookie && token && equal(token, csrfCookie));
}

export function adminOrigin(request: Request): string | null {
  const configured = process.env.ADMIN_ORIGIN;
  if (!configured && process.env.NODE_ENV === 'production') return null;
  try {
    const origin = new URL(configured ?? request.url);
    if (origin.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && origin.hostname === 'localhost')) return null;
    if (new URL(request.url).origin !== origin.origin) return null;
    return origin.origin;
  } catch {
    return null;
  }
}

export function apiOrigin(): string | null {
  try {
    const origin = new URL(process.env.CMS_API_ORIGIN ?? '');
    if (origin.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && origin.hostname === 'localhost')) return null;
    if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) return null;
    return origin.origin;
  } catch {
    return null;
  }
}

export function safeCookie(value: string): string | null {
  const name = value.split('=', 1)[0];
  if (!/^(?:__Host-)?cms_[a-zA-Z0-9_-]+$/.test(name) || /[\r\n]/.test(value)) return null;
  const pair = value.split(';', 1)[0];
  const maxAge = value.match(/(?:^|;)\s*Max-Age=(\d+)/i)?.[1];
  return `${pair}; Path=/; HttpOnly; Secure; SameSite=Lax${maxAge ? `; Max-Age=${maxAge}` : ''}`;
}
