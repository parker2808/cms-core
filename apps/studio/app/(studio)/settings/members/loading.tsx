import { MembersLoadingPanel } from '../../../../src/client/members-states.ts';

/**
 * Loading state for the members route (S2g PR8). Rendered inside the authenticated shell, which owns
 * <main>. It runs no query and reads no request input.
 */
export default function MembersLoading() {
  return <MembersLoadingPanel />;
}
