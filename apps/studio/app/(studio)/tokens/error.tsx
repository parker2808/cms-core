'use client';

import { MembersErrorPanel } from '../../../src/client/members-states.ts';

/**
 * Error boundary for the theme tokens route (S4 P14). Same rules as the members and sessions boundaries:
 * Next's `retry` is the only action, so a server-side failure is re-requested and not just reset on the
 * client. The error value is never read, shown, logged or passed on. The copy is fixed.
 */
export default function TokensError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <MembersErrorPanel
      onRetry={retry}
      heading="Theme tokens"
      message="Tokens could not load right now."
    />
  );
}
