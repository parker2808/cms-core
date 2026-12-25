'use client';

import { MembersErrorPanel } from '../../../src/client/members-states.ts';

/**
 * Error boundary for the delivery token route (S6 U1). The error value is never read, shown, logged or passed on: the
 * copy is fixed and names no cause, so a token list failure looks like any other outage to the owner.
 */
export default function DeliveryError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <MembersErrorPanel
      onRetry={retry}
      heading="Delivery"
      message="Delivery tokens could not load right now."
    />
  );
}
