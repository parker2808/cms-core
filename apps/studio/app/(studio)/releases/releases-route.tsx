'use client';

import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

import { ReleasesScreen, type ReleasesScreenView } from '../../../src/client/releases-view.ts';

/**
 * Client wrapper for the release history screen (S5 U4). It owns the router, so the view and its owner actions stay
 * free of next/*: after a rollback or restore saves (or an unknown outcome needs a reload), router.refresh reads the
 * page again and the held outcome, kept in the owner actions section, stays on screen.
 */
export function ReleasesRoute({ view }: { view: ReleasesScreenView }): ReactNode {
  const router = useRouter();
  return <ReleasesScreen view={view} onChanged={() => router.refresh()} />;
}
