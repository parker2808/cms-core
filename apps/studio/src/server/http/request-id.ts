import { randomUUID } from 'node:crypto';

import type { StudioIncomingRequest } from './studio-request.ts';

export function resolveRequestId(request: StudioIncomingRequest): string {
  void request;
  return randomUUID();
}