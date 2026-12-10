import { randomUUID } from 'node:crypto';

import type { StudioIncomingRequest } from './studio-request.ts';

const REQUEST_ID_HEADER = 'x-request-id';

export function resolveRequestId(request: StudioIncomingRequest): string {
  const header = request.headers.get(REQUEST_ID_HEADER)?.trim();
  if (header && header.length > 0 && header.length <= 40) {
    return header;
  }
  return randomUUID();
}