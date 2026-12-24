import { MembersLoadingPanel } from '../../../src/client/members-states.ts';

/**
 * Loading state for the theme tokens route (S4 P14). Without this file the members loading state would
 * show "Members and permissions" on this route during navigation. Rendered inside the shell; it runs no
 * query and reads no request input.
 */
export default function TokensLoading() {
  return <MembersLoadingPanel heading="Theme tokens" loadingText="Loading tokens…" />;
}
