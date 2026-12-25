import { createHash } from 'node:crypto';

import { z } from 'zod';

import { canonicalStringify } from './canonical-json';

// Unknown fields are kept, not refused, so additive changes (P9-R7) do not break
// older clients. They are part of the checksum (see checksumPayload).
const releaseMetaSchema = z.looseObject({
  id: z.string().min(1),
  seq: z.number().int().nonnegative(),
  checksum: z.string().regex(/^[0-9a-f]{64}$/i),
  minPackage: z.string().min(1),
  createdAt: z.string().min(1),
});

const releaseItemSchema = z.looseObject({
  kind: z.string().min(1),
  scope: z.string().min(1),
  key: z.string().min(1),
  doc: z.unknown(),
});

export const releaseEnvelopeSchema = z.looseObject({
  schemaVersion: z.literal(1),
  project: z.string().min(1),
  channel: z.string().min(1),
  release: releaseMetaSchema,
  channelRevision: z.number().int().nonnegative(),
  items: z.array(releaseItemSchema),
  /** Image host allowlist for the CSP `img-src` list (P9-R3, P5-R8). Optional: absent on older releases. */
  imageHosts: z.array(z.string().min(1)).optional(),
});

export type ReleaseEnvelope = z.infer<typeof releaseEnvelopeSchema>;

export type ReadReleaseOptions = {
  lastSeenSeq?: number;
  lastSeenChannelRevision?: number;
};

export class ReleaseReadError extends Error {
  constructor(
    readonly code: 'INVALID' | 'CHECKSUM' | 'STALE_SEQ' | 'STALE_CHANNEL_REVISION',
    message: string,
  ) {
    super(message);
    this.name = 'ReleaseReadError';
  }
}

/**
 * The whole envelope except `release.checksum`. Fields added later are hashed too, so
 * tampering with them fails. For today's fields this is the same hash as before.
 */
export function checksumPayload(envelope: ReleaseEnvelope): Record<string, unknown> {
  const release: Record<string, unknown> = { ...envelope.release };
  delete release.checksum;
  return { ...envelope, release };
}

export function computeReleaseChecksum(envelope: ReleaseEnvelope): string {
  const payload = checksumPayload(envelope);
  return createHash('sha256').update(canonicalStringify(payload)).digest('hex');
}

export function readRelease(input: unknown, options: ReadReleaseOptions = {}): ReleaseEnvelope {
  const parsed = releaseEnvelopeSchema.safeParse(input);
  if (!parsed.success) {
    throw new ReleaseReadError('INVALID', parsed.error.message);
  }
  const envelope = parsed.data;
  const expected = computeReleaseChecksum(envelope);
  if (expected !== envelope.release.checksum.toLowerCase()) {
    throw new ReleaseReadError('CHECKSUM', 'release checksum mismatch');
  }
  assertNotRegressed(envelope, options);
  return envelope;
}

/**
 * When the held channel revision is known, the revision decides (P9-R6): a rollback moves
 * the channel back to an older release, so its seq drops while its revision rises, and
 * that is accepted. A lower revision is refused, and so is a lower seq at the same
 * revision. With only a held seq, a lower seq is refused, as before.
 */
function assertNotRegressed(envelope: ReleaseEnvelope, options: ReadReleaseOptions): void {
  const { lastSeenSeq, lastSeenChannelRevision } = options;
  if (lastSeenChannelRevision !== undefined) {
    if (envelope.channelRevision < lastSeenChannelRevision) {
      throw new ReleaseReadError('STALE_CHANNEL_REVISION', 'channel revision regressed');
    }
    if (
      envelope.channelRevision === lastSeenChannelRevision &&
      lastSeenSeq !== undefined &&
      envelope.release.seq < lastSeenSeq
    ) {
      throw new ReleaseReadError('STALE_SEQ', 'release seq regressed');
    }
    return;
  }
  if (lastSeenSeq !== undefined && envelope.release.seq < lastSeenSeq) {
    throw new ReleaseReadError('STALE_SEQ', 'release seq regressed');
  }
}
