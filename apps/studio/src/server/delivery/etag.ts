import { createHash } from 'node:crypto';

import { canonicalStringify } from '@parker2808/cms-core/release';

// S6 P6 (design section 4; Revision 1 R1.1 and item 4): the strong ETag for one project's view of one channel.
// It covers the per-project checksum AND the channel revision. Without the revision, a publish followed by a
// rollback between two polls would return the same checksum and a 304, and the client would keep an old revision.
// The `imageHosts` part is added in P6b, with its own ETag version.

export const DELIVERY_ETAG_VERSION = 'v1';

export function deliveryEtag(input: {
  project: string;
  channel: string;
  checksum: string;
  channelRevision: number;
}): string {
  const digest = createHash('sha256')
    .update(canonicalStringify({ checksum: input.checksum, channelRevision: input.channelRevision }), 'utf8')
    .digest('hex');
  return `"${DELIVERY_ETAG_VERSION}.${input.project}.${input.channel}.${digest.slice(0, 32)}"`;
}

/**
 * True when an If-None-Match header lists the given tag. A list is accepted, and a weak `W/` prefix is removed before
 * the exact compare (a compressing CDN may weaken the tag; Vercel behaviour not verified here).
 */
export function ifNoneMatchHits(headerValue: string | null, etag: string): boolean {
  if (headerValue === null) return false;
  return headerValue
    .split(',')
    .map((part) => part.trim())
    .map((part) => (part.startsWith('W/') ? part.slice(2) : part))
    .some((part) => part === etag);
}
