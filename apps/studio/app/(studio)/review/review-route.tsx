'use client';

import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

import { ReviewScreen, type ReviewScreenView } from '../../../src/client/review-view.ts';

/**
 * Client wrapper for the review screen (S5 U2). It owns the router, so the review view and its controls stay free of
 * next/*: after a publish or a revert succeeds (or an unknown revert outcome), router.refresh reads the review again
 * and the page shows the saved state.
 */
export function ReviewRoute({ view }: { view: ReviewScreenView }): ReactNode {
  const router = useRouter();
  return <ReviewScreen view={view} onChanged={() => router.refresh()} />;
}
