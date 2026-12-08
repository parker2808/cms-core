import { createHash } from 'node:crypto';

import { z } from 'zod';

import { canonicalStringify } from './canonical-json';

const releaseMetaSchema = z
  .object({
    id: z.string().min(1),
    seq: z.number().int().nonnegative(),
    checksum: z.string().regex(/^[0-9a-f]{64}$/i),
    minPackage: z.string().min(1),
    createdAt: z.string().min(1),
  })
  .strict();

const releaseItemSchema = z
  .object({
    kind: z.string().min(1),
    scope: z.string().min(1),
    key: z.string().min(1),
    doc: z.unknown(),
  })
  .strict();

export const releaseEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    project: z.string().min(1),
    channel: z.string().min(1),
    release: releaseMetaSchema,
    channelRevision: z.number().int().nonnegative(),
    items: z.array(releaseItemSchema),
  })
  .strict();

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

export function checksumPayload(envelope: ReleaseEnvelope): Record<string, unknown> {
  return {
    schemaVersion: envelope.schemaVersion,
    project: envelope.project,
    channel: envelope.channel,
    channelRevision: envelope.channelRevision,
    items: envelope.items,
    release: {
      id: envelope.release.id,
      seq: envelope.release.seq,
      minPackage: envelope.release.minPackage,
      createdAt: envelope.release.createdAt,
    },
  };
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
  if (options.lastSeenSeq !== undefined && envelope.release.seq < options.lastSeenSeq) {
    throw new ReleaseReadError('STALE_SEQ', 'release seq regressed');
  }
  if (
    options.lastSeenChannelRevision !== undefined &&
    envelope.channelRevision < options.lastSeenChannelRevision
  ) {
    throw new ReleaseReadError('STALE_CHANNEL_REVISION', 'channel revision regressed');
  }
  return envelope;
}