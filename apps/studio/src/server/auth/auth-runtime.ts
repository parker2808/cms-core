import type { NextRequest } from 'next/server';

import { createStudioAuth } from './create-studio-auth.ts';

let studioAuth: ReturnType<typeof createStudioAuth> | undefined;

export function getStudioAuthRuntime() {
  if (!studioAuth) {
    studioAuth = createStudioAuth();
  }
  return studioAuth;
}

import { formatClearCsrfCookie } from '../http/csrf-cookie.ts';

async function postWithCsrfCleanup(request: NextRequest): Promise<Response> {
  const response = await getStudioAuthRuntime().handlers.POST(request);
  const path = new URL(request.url).pathname;
  if (path.endsWith('/signout')) {
    response.headers.append('set-cookie', formatClearCsrfCookie());
  }
  return response;
}

export const handlers = {
  GET: (request: NextRequest) => getStudioAuthRuntime().handlers.GET(request),
  POST: (request: NextRequest) => postWithCsrfCleanup(request),
};

export function auth() {
  return getStudioAuthRuntime().auth();
}

export function signIn(
  ...args: Parameters<ReturnType<typeof createStudioAuth>['signIn']>
) {
  return getStudioAuthRuntime().signIn(...args);
}

export function signOut(
  ...args: Parameters<ReturnType<typeof createStudioAuth>['signOut']>
) {
  return getStudioAuthRuntime().signOut(...args);
}