'use client';

import { MembersErrorPanel } from '../../../src/client/members-states.ts';

/**
 * Error boundary for the review route (S5 U1). Next passes a retry function, which re-requests the segment.
 * The error value is never read, shown, logged or passed on: the copy is fixed and carries no internal code,
 * so an integrity failure looks the same as a database outage to the owner.
 */
export default function ReviewError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <MembersErrorPanel
      onRetry={retry}
      heading="Review and publish"
      message="Review could not load right now."
    />
  );
}
