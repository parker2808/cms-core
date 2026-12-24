import { MembersLoadingPanel } from '../../../../../src/client/members-states.ts';

/**
 * Loading state for My sessions (S2g PR13 follow-up). Without this file the members loading state would
 * show "Members and permissions" on this route during navigation. Rendered inside the shell; no query, no input.
 */
export default function MySessionsLoading() {
  return <MembersLoadingPanel heading="My sessions" loadingText="Loading sessions…" />;
}
