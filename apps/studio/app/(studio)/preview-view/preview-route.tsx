'use client';

import type { ReactNode } from 'react';

import { PreviewParent, type PreviewViewData } from '../../../src/client/preview-parent.ts';

/**
 * Client boundary for the preview page (S5 V2). The page is a server component that reads the data; the parent, the
 * handshake and the frame are client code. Nothing here reads a request or the database.
 */
export function PreviewRoute({ data }: { data: PreviewViewData }): ReactNode {
  return <PreviewParent data={data} />;
}
