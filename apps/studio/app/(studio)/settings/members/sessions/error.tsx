'use client';

import { MembersErrorPanel } from '../../../../../src/client/members-states.ts';

/**
 * Error boundary for My sessions (S2g PR13 follow-up). Same rules as the members boundary: Next's `retry`
 * is the only action, and the error value is never read, shown, logged or passed on. The copy is fixed.
 */
export default function MySessionsError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <MembersErrorPanel
      onRetry={retry}
      heading="My sessions"
      message="Sessions could not load right now."
    />
  );
}
