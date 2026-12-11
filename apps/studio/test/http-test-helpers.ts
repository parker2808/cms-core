import { csrfCookieName, sessionCookieName } from '../src/server/auth/auth-env.ts';
import { generateCsrfToken, hashCsrfToken } from '../src/server/auth/csrf-token.ts';
import { SESSION_SLIDING_MS } from '../src/server/auth/session-lifetime.ts';
import { createStudioAdapter } from '../src/server/auth/studio-adapter.ts';
import { CSRF_HEADER } from '../src/server/http/csrf-verify.ts';
import { studioRouteInputSchema } from '../src/server/http/route-structured-input.ts';
import { createAuthTestDb } from './auth-fixtures.ts';

export const HTTP_TEST_ORIGIN = 'http://localhost:3000';

const HTTP_TEST_AUTH_SECRET = 'studio-http-test-auth-secret-32ch!';
if (!process.env.AUTH_SECRET?.trim()) {
  process.env.AUTH_SECRET = HTTP_TEST_AUTH_SECRET;
}

export function asStudioRequest(url: string, init: RequestInit) {
  const request = new Request(url, init);
  const headers = request.headers;
  return Object.assign(request, {
    nextUrl: new URL(request.url),
    cookies: {
      get: (name: string) => {
        const cookieHeader = headers.get('cookie');
        if (!cookieHeader) return undefined;
        for (const part of cookieHeader.split(';')) {
          const trimmed = part.trim();
          if (trimmed.startsWith(`${name}=`)) {
            return { value: trimmed.slice(name.length + 1) };
          }
        }
        return undefined;
      },
    },
  });
}

export type SeededSession = {
  plain: string;
  csrf: string;
  memberId: string;
  userId: string;
};

export async function seedSession(
  db: ReturnType<typeof createAuthTestDb>,
  now: Date,
  role: 'owner' | 'member',
  options: { projects?: Record<string, 'editor' | 'viewer'> } = {},
): Promise<SeededSession> {
  const adapter = createStudioAdapter({ db, now: () => now });
  const user = await adapter.createUser!({
    id: 'u',
    name: 'm',
    email: '',
    emailVerified: null,
  });
  const member = await db.member.create({
    data: {
      githubId: `${Date.now()}${Math.random()}`.slice(0, 12),
      login: 'mem',
      role,
      status: 'active',
      userId: user.id,
    },
  });
  for (const [projectId, projectRole] of Object.entries(options.projects ?? {})) {
    db.addProjectMember(member.id, projectId, projectRole);
  }
  const plain = `session-${member.id}`;
  await adapter.createSession!({
    sessionToken: plain,
    userId: user.id,
    expires: new Date(now.getTime() + SESSION_SLIDING_MS),
  });
  const csrf = generateCsrfToken();
  const sessionRow = [...db.__sessions.values()].find((row) => row.userId === user.id)!;
  await db.session.update({
    where: { id: sessionRow.id },
    data: { csrfHash: hashCsrfToken(csrf) },
  });
  return { plain, csrf, memberId: member.id, userId: user.id };
}

export function sessionCookie(plain: string): string {
  return `${sessionCookieName()}=${plain}`;
}

export function csrfCookie(token: string): string {
  return `${csrfCookieName()}=${encodeURIComponent(token)}`;
}

export function actionHeaders(
  plain: string,
  csrf: string,
  extra: Record<string, string> = {},
): Headers {
  return new Headers({
    host: 'localhost:3000',
    'x-forwarded-proto': 'http',
    origin: HTTP_TEST_ORIGIN,
    cookie: sessionCookie(plain),
    [CSRF_HEADER]: csrf,
    'content-type': 'application/json',
    ...extra,
  });
}

export { studioRouteInputSchema };