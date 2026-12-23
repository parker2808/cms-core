'use client';

import { MembersErrorPanel } from '../../../../src/client/members-states.ts';

/**
 * Error boundary for the members route (S2g PR8). Next passes the error and a retry function (`retry`,
 * declared in the installed Next 16.5.1 error boundary types). Retry re-requests the segment; a plain
 * client reset did not recover a server-side failure in the browser check. The error value is never read,
 * shown, logged or passed on: only retry becomes the Retry action.
 */
export default function MembersError({ retry }: { error: unknown; retry: () => void }) {
  return <MembersErrorPanel onRetry={retry} />;
}
