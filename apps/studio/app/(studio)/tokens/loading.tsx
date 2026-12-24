import { MembersLoadingPanel } from '../../../src/client/members-states.ts';

/**
 * Loading state for the theme tokens route (S4 P14). The members loading state covers only the members
 * routes, so without this file /tokens has no loading state of its own during navigation. Rendered inside
 * the shell; it runs no query and reads no request input.
 *
 * Because this file streams the page, a scope the actor may not see is answered with the not-found UI and
 * HTTP 200 (noindex), not 404. The API routes still return a real 404 (see docs/plans/studio-v2/04-theme-tokens.md).
 */
export default function TokensLoading() {
  return <MembersLoadingPanel heading="Theme tokens" loadingText="Loading tokens…" />;
}
