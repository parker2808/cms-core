import { createHash } from 'node:crypto';

import {
  canonicalStringify,
  computeReleaseChecksum,
  type ReleaseEnvelope,
} from '@parker2808/cms-core/release';

import type {
  DeliveryBlobRow,
  DeliveryItemRow,
  DeliveryReleaseRow,
} from '../db/studio-db-types.ts';
import {
  compareText,
  projectChecksums,
  RELEASE_MAX_BYTES,
} from '../releases/release-doc.ts';
import { SHARED_SCOPE } from '../tokens/read-tokens.ts';

// S6 P6 (design section 4; Revision 1 R1.1 item 2): builds the envelope for one (release, project, channel).
// Pure: no database, no clock. Every stored doc is verified before anything is served, and the included items are
// checked against the stored per-project checksum. The size rule is the publish rule: the sum of canonical doc bytes of
// the included items must not exceed RELEASE_MAX_BYTES. There is no serialized-size limit here.
// S6 P6b: `imageHosts` (already validated by servedImageHosts) is sent only when the list is not empty, so a project
// without hosts gets the same envelope as before P6b, which strict older clients accept. The checksum covers it.

export type DeliveryIntegrityCode = 'BLOB_CHECKSUM' | 'MANIFEST' | 'SIZE' | 'MISSING_BLOB' | 'SCOPE_WITHOUT_ROW';

export class DeliveryIntegrityError extends Error {
  readonly code: DeliveryIntegrityCode;

  constructor(code: DeliveryIntegrityCode) {
    super(code);
    this.name = 'DeliveryIntegrityError';
    this.code = code;
  }
}

export type BuildEnvelopeInput = {
  project: string;
  channel: string;
  channelRevision: number;
  release: DeliveryReleaseRow;
  /** Project key whose view is served. The shared scope is always included. */
  projectKey: string;
  /** True when a ReleaseProjectChecksum row exists for this project; false means the shared row is the checksum. */
  hasProjectRow: boolean;
  /** The stored checksum the included items must reproduce. */
  expectedChecksum: string;
  /** The validated image host list for this project (see servedImageHosts). Empty means the field is left out. */
  imageHosts: readonly string[];
  items: DeliveryItemRow[];
  blobs: DeliveryBlobRow[];
};

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Scopes a delivery read may include: the shared layer and this project. Anything else is never read. */
export function deliveryScopes(projectKey: string): string[] {
  return [SHARED_SCOPE, projectKey];
}

export function buildDeliveryEnvelope(input: BuildEnvelopeInput): ReleaseEnvelope {
  const included = input.items.filter((item) => item.scope === SHARED_SCOPE || item.scope === input.projectKey);
  if (included.length !== input.items.length) throw new DeliveryIntegrityError('MANIFEST');
  // A project with no checksum row is covered by the shared row alone, so it can hold no items of its own.
  if (!input.hasProjectRow && included.some((item) => item.scope === input.projectKey)) {
    throw new DeliveryIntegrityError('SCOPE_WITHOUT_ROW');
  }

  const blobByChecksum = new Map<string, DeliveryBlobRow>();
  for (const blob of input.blobs) blobByChecksum.set(blob.checksum, blob);

  let sizeBytes = 0;
  const items = included.map((item) => {
    const blob = blobByChecksum.get(item.blobChecksum);
    if (!blob) throw new DeliveryIntegrityError('MISSING_BLOB');
    const canonical = canonicalStringify(blob.doc);
    if (sha256Hex(canonical) !== item.blobChecksum) throw new DeliveryIntegrityError('BLOB_CHECKSUM');
    sizeBytes += Buffer.byteLength(canonical, 'utf8');
    return { kind: item.kind, scope: item.scope, key: item.key, doc: blob.doc, checksum: item.blobChecksum };
  });
  if (sizeBytes > RELEASE_MAX_BYTES) throw new DeliveryIntegrityError('SIZE');

  // The manifest over the included items must equal the stored checksum for this view (the project row, or shared).
  const rowKey = input.hasProjectRow ? input.projectKey : SHARED_SCOPE;
  const manifest = projectChecksums(items, [input.projectKey]).find((row) => row.projectKey === rowKey);
  if (manifest === undefined || manifest.checksum !== input.expectedChecksum) {
    throw new DeliveryIntegrityError('MANIFEST');
  }

  const sorted = items
    .map(({ kind, scope, key, doc }) => ({ kind, scope, key, doc }))
    .sort(
      (a, b) =>
        compareText(a.kind, b.kind) || compareText(a.scope, b.scope) || compareText(a.key, b.key),
    );

  const envelope: ReleaseEnvelope = {
    schemaVersion: 1,
    project: input.project,
    channel: input.channel,
    release: {
      id: input.release.id,
      seq: input.release.seq,
      checksum: '0'.repeat(64),
      minPackage: input.release.minPackage,
      createdAt: input.release.createdAt.toISOString(),
    },
    channelRevision: input.channelRevision,
    items: sorted,
    ...(input.imageHosts.length > 0 ? { imageHosts: [...input.imageHosts] } : {}),
  };
  // The per-response checksum excludes release.checksum itself, so it is computed on the placeholder-free payload.
  envelope.release.checksum = computeReleaseChecksum(envelope);
  return envelope;
}
