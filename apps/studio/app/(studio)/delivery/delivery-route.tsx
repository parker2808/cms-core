'use client';

import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

import { DeliveryScreen } from '../../../src/client/delivery-screen.ts';
import type { DeliveryScreenView } from '../../../src/client/delivery-view.ts';

/**
 * Client wrapper for the delivery token screen (S6 U1). It owns the router, so the screen stays free of next/*. After a
 * create or revoke, router.refresh reads the page again; the screen keeps its one-time token and its notice across that
 * refresh. This module exports only the component.
 */
export function DeliveryRoute({ view }: { view: DeliveryScreenView }): ReactNode {
  const router = useRouter();
  return <DeliveryScreen view={view} onChanged={() => router.refresh()} />;
}
