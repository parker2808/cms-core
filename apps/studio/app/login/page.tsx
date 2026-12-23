import { redirect } from 'next/navigation';

import { LoginPanel } from '../../src/client/login-panel.ts';
import { decideLoginPage } from '../../src/client/login-state.ts';
import { getStudioSession } from '../../src/server/auth/index.ts';

type LoginPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Sign-in page (WF-2.1). Thin: every decision and every derived value comes from decideLoginPage. */
export default async function LoginPage({ searchParams }: LoginPageProps) {
  const query = await searchParams;
  const session = await getStudioSession();
  const decision = decideLoginPage({ query, signedIn: session !== null });
  if (decision.kind === 'redirect') redirect(decision.to);
  return <LoginPanel state={decision.state} callbackUrl={decision.callbackUrl} />;
}
