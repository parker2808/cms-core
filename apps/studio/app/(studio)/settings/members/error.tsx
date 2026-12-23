'use client';

import { MembersErrorPanel } from '../../../../src/client/members-states.ts';

/**
 * Error boundary for the members route (S2g PR8). Next passes the error and a reset function. The error
 * value is never read, shown, logged or passed on: only reset becomes the Retry action.
 */
export default function MembersError({ reset }: { error: unknown; reset: () => void }) {
  return <MembersErrorPanel onRetry={reset} />;
}
