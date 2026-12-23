import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { CsrfProvider } from '../../src/client/csrf-provider.ts';
import { StudioShell } from '../../src/client/studio-shell.ts';
import { csrfCookieName, sessionCookieName } from '../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../src/server/auth/index.ts';

/**
 * Authenticated layout (F3). No session: /login?reason=expired when a session cookie exists, else /login.
 * Writes no cookies. Pages check the session and permission themselves (P2-R4), so this is not the boundary.
 */
export default async function StudioLayout({ children }: { children: ReactNode }) {
  const session = await getStudioSession();
  const jar = await cookies();
  if (session === null) {
    redirect(jar.has(sessionCookieName()) ? '/login?reason=expired' : '/login');
  }
  return (
    <CsrfProvider initialToken={jar.get(csrfCookieName())?.value ?? null}>
      <StudioShell login={session.user.login ?? null}>{children}</StudioShell>
    </CsrfProvider>
  );
}
