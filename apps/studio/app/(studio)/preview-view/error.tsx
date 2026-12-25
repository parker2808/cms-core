'use client';

import { MembersErrorPanel } from '../../../src/client/members-states.ts';

/**
 * Error boundary for the preview route (S5 V2). Next passes a retry function, which re-requests the segment. The error
 * value is never read, shown or logged: the copy is fixed and carries no internal code.
 */
export default function PreviewViewError({ retry }: { error: unknown; retry: () => void }) {
  return <MembersErrorPanel onRetry={retry} heading="Preview" message="Preview could not load right now." />;
}
