import type { StudioTx } from '../db/index.ts';
import { type CheckProject, type ReleaseCheckReport, runReleaseChecks } from './release-checks.ts';
import {
  buildSnapshot,
  type DraftRow,
  draftSetChecksum,
  type LatestChannel,
  type PreviousItem,
  releaseChecksum,
  type Snapshot,
} from './release-doc.ts';

// S5 P9a / P7: the one path from the database to a release snapshot. The reads go through a reader, and
// the computation is pure. Publish passes the locking reader inside its write transaction (it locks in
// design order and then writes). Review passes the plain reader inside one read-only transaction, and
// it computes after that transaction ends. Both call computeReleaseSnapshot, so they cannot disagree
// about what a snapshot is.

export type ReleaseHeadRow = { releaseId: string | null; seq: number };

export type ReleaseRow = { id: string; seq: number; checksum: string; itemCount: number };

/**
 * A project row of the snapshot. `name` is read only by the plain (review) reader, for the sample labels; the
 * publish reader does not read it and the checks and the snapshot never use it.
 */
export type ReleaseProjectRow = CheckProject & { name?: string };

/** The reads one snapshot needs, in the order readReleaseInputs calls them. */
export type ReleaseSnapshotReader = {
  head: () => Promise<ReleaseHeadRow>;
  projects: () => Promise<ReleaseProjectRow[]>;
  latestChannels: () => Promise<LatestChannel[]>;
  drafts: () => Promise<DraftRow[]>;
  release: (id: string) => Promise<ReleaseRow | null>;
  items: (releaseId: string, itemCount: number) => Promise<PreviousItem[]>;
};

export type ReleaseInputs = {
  head: ReleaseHeadRow;
  projects: ReleaseProjectRow[];
  channels: LatestChannel[];
  drafts: DraftRow[];
  release: ReleaseRow | null;
  items: PreviousItem[];
};

export type ReleaseSnapshotRead = {
  head: ReleaseHeadRow;
  channels: LatestChannel[];
  snapshot: Snapshot;
  checks: ReleaseCheckReport;
  draftSetChecksum: string;
  releaseChecksum: string;
};

export type ReleaseIntegrityCode = 'RELEASE_HEAD_MISMATCH' | 'RELEASE_MANIFEST_MISMATCH';

/** The head, the latest release row or its manifest does not match. The message is the code, never values. */
export class ReleaseReviewIntegrityError extends Error {
  readonly code: ReleaseIntegrityCode;

  constructor(code: ReleaseIntegrityCode) {
    super(code);
    this.name = 'ReleaseReviewIntegrityError';
    this.code = code;
  }
}

/** Publish's reads: locking (FOR UPDATE) reads in design order. Use only inside the publish write transaction. */
export function lockingReleaseReader(tx: StudioTx): ReleaseSnapshotReader {
  return {
    head: () => tx.lockReleaseHead(),
    projects: () => tx.lockAllProjects(),
    latestChannels: () => tx.lockLatestChannels(),
    drafts: () => tx.lockAllDrafts(),
    release: (id) => tx.lockReleaseById(id),
    items: (releaseId, itemCount) => tx.lockReleaseItems(releaseId, itemCount),
  };
}

/**
 * Review's reads: plain snapshot reads. Inside one transaction they all see the same start snapshot, so the
 * review is one consistent view, and it takes no lock that a save or a publish would wait on (design 2.6).
 * The plain head read never inserts. Each query selects only what the snapshot needs.
 */
export function plainReleaseReader(tx: StudioTx): ReleaseSnapshotReader {
  return {
    head: () => tx.readReleaseHead(),
    projects: () =>
      tx.project.findMany({
        select: { key: true, name: true, status: true, packageVersion: true },
        orderBy: { id: 'asc' },
      }),
    latestChannels: async () => {
      const rows = await tx.channel.findMany({
        where: { policy: 'latest', project: { status: 'active' } },
        select: { name: true, releaseId: true, project: { select: { key: true } } },
        orderBy: { id: 'asc' },
      });
      return rows.map((row) => ({ projectKey: row.project.key, channelName: row.name, releaseId: row.releaseId }));
    },
    drafts: () =>
      tx.draft.findMany({
        select: { id: true, kind: true, scope: true, key: true, doc: true, revision: true },
        orderBy: { id: 'asc' },
      }),
    release: (id) => tx.readReleaseById(id),
    items: (releaseId, itemCount) => tx.readReleaseItems(releaseId, itemCount),
  };
}

/**
 * Reads every input in publish's order: head, projects, latest channels, drafts, then the latest release
 * and its items when the head names one. The reader decides whether these are locking or plain reads. Pure
 * computation happens later, in computeReleaseSnapshot.
 */
export async function readReleaseInputs(reader: ReleaseSnapshotReader): Promise<ReleaseInputs> {
  const head = await reader.head();
  const projects = await reader.projects();
  const channels = await reader.latestChannels();
  const drafts = await reader.drafts();
  if (head.releaseId === null) {
    return { head, projects, channels, drafts, release: null, items: [] };
  }
  const release = await reader.release(head.releaseId);
  if (release === null) return { head, projects, channels, drafts, release: null, items: [] };
  const items = await reader.items(release.id, release.itemCount);
  return { head, projects, channels, drafts, release, items };
}

/**
 * The pure part: checks the head and the latest release against each other and their manifest, then builds
 * the snapshot, the checks and both checksums. A stored doc that does not hash to its blob checksum throws
 * from buildSnapshot. Nothing here reads the database or writes.
 */
export function computeReleaseSnapshot(inputs: ReleaseInputs): ReleaseSnapshotRead {
  const { head, release, items } = inputs;
  if (head.releaseId === null) {
    if (head.seq !== 0) throw new ReleaseReviewIntegrityError('RELEASE_HEAD_MISMATCH');
  } else {
    // The id column is case-insensitive, so the stored id must equal the head's exactly.
    if (release === null || release.id !== head.releaseId || release.seq !== head.seq) {
      throw new ReleaseReviewIntegrityError('RELEASE_HEAD_MISMATCH');
    }
    const manifest = releaseChecksum(
      items.map((item) => ({ kind: item.kind, scope: item.scope, key: item.key, checksum: item.blobChecksum })),
    );
    if (manifest !== release.checksum) throw new ReleaseReviewIntegrityError('RELEASE_MANIFEST_MISMATCH');
  }

  const snapshot = buildSnapshot({
    drafts: inputs.drafts,
    previousItems: items,
    projects: inputs.projects.map(({ key, status }) => ({ key, status })),
  });
  const checks = runReleaseChecks({ snapshot, projects: inputs.projects });
  return {
    head,
    channels: inputs.channels,
    snapshot,
    checks,
    draftSetChecksum: draftSetChecksum({
      baseSeq: head.seq,
      checksumDrafts: snapshot.checksumDrafts,
      channels: inputs.channels,
    }),
    releaseChecksum: releaseChecksum(snapshot.items),
  };
}

/** Read and compute in one call. Publish uses this inside its write transaction, before any write. */
export async function readReleaseSnapshot(reader: ReleaseSnapshotReader): Promise<ReleaseSnapshotRead> {
  return computeReleaseSnapshot(await readReleaseInputs(reader));
}
