import { randomBytes } from 'node:crypto';

import { NextRequest, NextResponse } from 'next/server';

import { adminOrigin } from '@/lib/security';

export const dynamic = 'force-dynamic';

export function GET(request: NextRequest) {
  const origin = adminOrigin(request);
  if (!origin || (request.headers.get('origin') && request.headers.get('origin') !== origin))
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const token = request.cookies.get('cms_csrf')?.value ?? randomBytes(32).toString('hex');
  const response = NextResponse.json({ token }, { headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
  response.cookies.set('cms_csrf', token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' });
  return response;
}
