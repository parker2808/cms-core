import { NextRequest, NextResponse } from 'next/server';

import { adminOrigin, allowedRequest, apiOrigin, permittedPath, safeCookie } from '@/lib/security';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' };
type Context = { params: Promise<{ path: string[] }> };

async function proxy(request: NextRequest, context: Context) {
  const path = permittedPath((await context.params).path);
  const origin = adminOrigin(request);
  const upstream = apiOrigin();
  if (!path) return NextResponse.json({ error: 'Not found' }, { status: 404, headers });
  if (path.startsWith('public/') && request.method !== 'GET')
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers });
  if (!origin || !upstream) return NextResponse.json({ error: 'Unavailable' }, { status: 503, headers });
  if (!allowedRequest(request, origin, request.cookies.get('cms_csrf')?.value))
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers });

  const url = new URL(`/api/cms/${path}`, upstream);
  for (const [key, value] of request.nextUrl.searchParams) url.searchParams.append(key, value);
  const forward = new Headers();
  for (const name of ['accept', 'content-type', 'if-match', 'x-cms-csrf']) {
    const value = request.headers.get(name);
    if (value) forward.set(name, value);
  }
  forward.set('origin', origin);
  const cookies = request.cookies.getAll().filter(({ name }) => /^(?:__Host-)?cms_[a-zA-Z0-9_-]+$/.test(name));
  if (cookies.length) forward.set('cookie', cookies.map(({ name, value }) => `${name}=${value}`).join('; '));
  try {
    const response = await fetch(url, {
      method: request.method,
      headers: forward,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer(),
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    if (response.status >= 300 && response.status < 400)
      return NextResponse.json({ error: 'Upstream redirect denied' }, { status: 502, headers });
    const login = path === 'auth/login' && response.ok;
    const payload = login ? await response.text() : undefined;
    const result = new NextResponse(payload ?? response.body, { status: response.status, headers });
    const contentType = response.headers.get('content-type');
    if (contentType) result.headers.set('content-type', contentType);
    if (login && payload) {
      try {
        const data = JSON.parse(payload) as { csrfToken?: unknown };
        if (typeof data.csrfToken === 'string' && /^[a-zA-Z0-9_-]{24,256}$/.test(data.csrfToken))
          result.cookies.set('cms_csrf', data.csrfToken, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' });
      } catch { return NextResponse.json({ error: 'Invalid login response' }, { status: 502, headers }); }
    }
    if (path === 'auth/logout' && response.ok) result.cookies.delete('cms_csrf');
    for (const cookie of response.headers.getSetCookie()) {
      const sanitized = safeCookie(cookie);
      if (sanitized) result.headers.append('set-cookie', sanitized);
    }
    return result;
  } catch {
    return NextResponse.json({ error: 'CMS unavailable' }, { status: 502, headers });
  }
}

export { proxy as DELETE, proxy as GET, proxy as PATCH, proxy as POST, proxy as PUT };
