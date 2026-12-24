import { createHash } from 'node:crypto';

import { canonicalStringify, type TokenSetDoc } from '@parker2808/cms-core/release';

import { SHARED_SCOPE, TOKEN_DRAFT_KIND } from '../tokens/read-tokens.ts';
import { sanitizeStoredDoc } from '../tokens/token-doc.ts';

// Pure release document logic for Part 8 (S5 P2; design R2.1). No DB, route or React import.
// Every format here is stored for ever (ItemBlob, Release, ReleaseProjectChecksum). Do not add,
// rename or reorder anything; a change needs a new schemaVersion.

export const MIN_PACKAGE = '0.2.0';
export const DOC_MAX_BYTES = 262144;
export const RELEASE_MAX_BYTES = 1048576;

export type DraftRow = { id: string; kind: string; scope: string; key: string; doc: unknown; revision: number };
export type PreviousItem = { kind: string; scope: string; key: string; blobChecksum: string; doc: unknown };
// Anything but 'active' counts as archived.
export type ProjectRow = { key: string; status: string };
export type LatestChannel = { projectKey: string; channelName: string; releaseId: string | null };
export type SnapshotItem = {
  kind: string;
  scope: string;
  key: string;
  checksum: string;
  doc: unknown;
  sizeBytes: number;
};
export type Change = {
  kind: string;
  scope: string;
  key: string;
  type: 'added' | 'changed' | 'removed';
  draftId: string;
  revision: number;
  before: unknown;
  after: TokenSetDoc | null;
};
export type DocProblem = {
  kind: string;
  scope: string;
  key: string;
  draftId: string;
  orphans: string[];
  invalid: string[];
};
export type Snapshot = {
  items: SnapshotItem[];
  changes: Change[];
  problems: DocProblem[];
  checksumDrafts: [draftId: string, revision: number][];
  itemCount: number;
  sizeBytes: number;
};

export class ReleaseDataError extends Error {
  readonly code: 'UNKNOWN_KIND' | 'UNKNOWN_SCOPE' | 'MISSING_DRAFT' | 'BLOB_CHECKSUM';

  constructor(code: 'UNKNOWN_KIND' | 'UNKNOWN_SCOPE' | 'MISSING_DRAFT' | 'BLOB_CHECKSUM') {
    super(code);
    this.code = code;
  }
}

type Identity = { kind: string; scope: string; key: string };
type ManifestItem = Pick<SnapshotItem, 'kind' | 'scope' | 'key' | 'checksum'>;

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareIdentity(a: Identity, b: Identity): number {
  return compareText(a.kind, b.kind) || compareText(a.scope, b.scope) || compareText(a.key, b.key);
}

export function hashCanonical(value: unknown): string {
  return createHash('sha256').update(canonicalStringify(value), 'utf8').digest('hex');
}

function byteSize(doc: unknown): number {
  return Buffer.byteLength(canonicalStringify(doc), 'utf8');
}

function identityOf(row: Identity): string {
  return JSON.stringify([row.kind, row.scope, row.key]);
}

function carried(prev: PreviousItem): SnapshotItem {
  return {
    kind: prev.kind,
    scope: prev.scope,
    key: prev.key,
    checksum: prev.blobChecksum,
    doc: prev.doc,
    sizeBytes: byteSize(prev.doc),
  };
}

// A missing or null stored doc is held: invalid ['(document)'], so a stored JSON null is never a
// removal (see buildSnapshot step d). An empty document (no values) is `null` with nothing invalid.
export function toPublishDoc(raw: unknown): {
  doc: TokenSetDoc | null;
  orphans: string[];
  invalid: string[];
} {
  if (raw === null || raw === undefined) return { doc: null, orphans: [], invalid: ['(document)'] };
  const sanitized = sanitizeStoredDoc(raw);
  const doc = Object.keys(sanitized.doc.values).length === 0 ? null : sanitized.doc;
  return { doc, orphans: sanitized.orphans, invalid: sanitized.invalid };
}

export function buildSnapshot(input: {
  drafts: DraftRow[];
  previousItems: PreviousItem[];
  projects: ProjectRow[];
}): Snapshot {
  const scopes = new Set<string>([SHARED_SCOPE, ...input.projects.map((project) => project.key)]);
  const archived = new Set(
    input.projects.filter((project) => project.status !== 'active').map((project) => project.key),
  );
  for (const row of [...input.drafts, ...input.previousItems]) {
    if (row.kind !== TOKEN_DRAFT_KIND) throw new ReleaseDataError('UNKNOWN_KIND');
    if (!scopes.has(row.scope)) throw new ReleaseDataError('UNKNOWN_SCOPE');
  }
  for (const item of input.previousItems) {
    if (hashCanonical(item.doc) !== item.blobChecksum) throw new ReleaseDataError('BLOB_CHECKSUM');
  }

  const drafts = new Map<string, DraftRow>();
  const previous = new Map<string, PreviousItem>();
  const identities = new Map<string, Identity>();
  for (const draft of input.drafts) {
    drafts.set(identityOf(draft), draft);
    identities.set(identityOf(draft), draft);
  }
  for (const item of input.previousItems) {
    previous.set(identityOf(item), item);
    identities.set(identityOf(item), item);
  }

  const items: SnapshotItem[] = [];
  const changes: Change[] = [];
  const problems: DocProblem[] = [];
  const checksumDrafts: [string, number][] = [];

  for (const [id, identity] of identities) {
    const { kind, scope, key } = identity;
    const draft = drafts.get(id);
    const prev = previous.get(id);

    if (archived.has(scope)) {
      if (prev) items.push(carried(prev));
      continue;
    }
    if (!draft) throw new ReleaseDataError('MISSING_DRAFT');

    const publish = toPublishDoc(draft.doc);
    if (publish.orphans.length > 0 || publish.invalid.length > 0) {
      problems.push({
        kind,
        scope,
        key,
        draftId: draft.id,
        orphans: [...publish.orphans].sort(compareText),
        invalid: [...publish.invalid].sort(compareText),
      });
    }
    if (publish.invalid.length > 0) {
      if (prev) items.push(carried(prev));
      checksumDrafts.push([draft.id, draft.revision]);
      continue;
    }
    if (publish.doc === null) {
      if (prev) {
        changes.push({
          kind,
          scope,
          key,
          type: 'removed',
          draftId: draft.id,
          revision: draft.revision,
          before: prev.doc,
          after: null,
        });
        checksumDrafts.push([draft.id, draft.revision]);
      }
      continue;
    }

    const doc = publish.doc;
    const checksum = hashCanonical(doc);
    items.push({ kind, scope, key, checksum, doc, sizeBytes: byteSize(doc) });
    if (!prev) {
      changes.push({
        kind,
        scope,
        key,
        type: 'added',
        draftId: draft.id,
        revision: draft.revision,
        before: null,
        after: doc,
      });
      checksumDrafts.push([draft.id, draft.revision]);
    } else if (checksum !== prev.blobChecksum) {
      changes.push({
        kind,
        scope,
        key,
        type: 'changed',
        draftId: draft.id,
        revision: draft.revision,
        before: prev.doc,
        after: doc,
      });
      checksumDrafts.push([draft.id, draft.revision]);
    }
  }

  items.sort(compareIdentity);
  changes.sort(compareIdentity);
  problems.sort(compareIdentity);
  checksumDrafts.sort((a, b) => compareText(a[0], b[0]));

  return {
    items,
    changes,
    problems,
    checksumDrafts,
    itemCount: items.length,
    sizeBytes: items.reduce((sum, item) => sum + item.sizeBytes, 0),
  };
}

function manifestHash(items: ManifestItem[]): string {
  const sorted = [...items].sort(compareIdentity).map((item) => ({
    kind: item.kind,
    scope: item.scope,
    key: item.key,
    checksum: item.checksum,
  }));
  return hashCanonical({ schemaVersion: 1, items: sorted });
}

export function releaseChecksum(items: ManifestItem[]): string {
  return manifestHash(items);
}

// One row for the shared layer (shared items only) and one per project key, archived included.
export function projectChecksums(
  items: ManifestItem[],
  projectKeys: string[],
): { projectKey: string; checksum: string }[] {
  return [SHARED_SCOPE, ...projectKeys]
    .sort(compareText)
    .map((projectKey) => ({
      projectKey,
      checksum: manifestHash(
        items.filter((item) => item.scope === SHARED_SCOPE || item.scope === projectKey),
      ),
    }));
}

export function draftSetChecksum(input: {
  baseSeq: number;
  checksumDrafts: Snapshot['checksumDrafts'];
  channels: LatestChannel[];
}): string {
  const changes = input.checksumDrafts
    .map(([draftId, revision]): [string, number] => [draftId, revision])
    .sort((a, b) => compareText(a[0], b[0]));
  const channels = input.channels
    .map((channel): [string, string, string | null] => [
      channel.projectKey,
      channel.channelName,
      channel.releaseId,
    ])
    .sort((a, b) => compareText(a[0], b[0]) || compareText(a[1], b[1]));
  return hashCanonical({ baseSeq: input.baseSeq, changes, channels });
}

export function normalizeNotes(notes: string | null | undefined): string | null {
  if (notes === null || notes === undefined) return null;
  const trimmed = notes.trim();
  return trimmed === '' ? null : trimmed;
}

export function publishBodyHash(input: { draftSetChecksum: string; notes?: string | null }): string {
  return hashCanonical({
    draftSetChecksum: input.draftSetChecksum,
    notes: normalizeNotes(input.notes),
  });
}
