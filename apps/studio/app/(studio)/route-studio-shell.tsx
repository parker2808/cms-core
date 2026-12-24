'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { StudioShell } from '../../src/client/studio-shell.ts';

/**
 * Authenticated shell with the current nav item (S4 P15). This client wrapper reads the path with
 * usePathname and passes it to StudioShell, so the tested client module does not import next/*. The
 * authenticated layout renders this in place of StudioShell. Only the login string crosses from the server.
 */
export function RouteStudioShell({ login, children }: { login: string | null; children?: ReactNode }) {
  const pathname = usePathname();
  return <StudioShell login={login} pathname={pathname}>{children}</StudioShell>;
}
