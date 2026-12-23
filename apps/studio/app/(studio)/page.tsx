import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { sessionCookieName } from '../../src/server/auth/auth-env.ts';
import { getStudioSession } from '../../src/server/auth/index.ts';

/**
 * Studio home (PR5b). Checks the session itself with the same redirect targets as the layout, because
 * pages are not the boundary (P2-R4). The shell supplies the one <main id="content">, so this page adds none.
 */
export default async function HomePage() {
  const session = await getStudioSession();
  if (session === null) {
    const jar = await cookies();
    redirect(jar.has(sessionCookieName()) ? '/login?reason=expired' : '/login');
  }
  return (
    <>
      <h1>Studio</h1>
      <p>Workspace skeleton (S2a). Auth, database, and health routes arrive in later phases.</p>
    </>
  );
}
