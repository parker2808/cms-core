import { type AuthenticatedActor, can } from '../auth/policy.ts';
import type { StudioDb, StudioTx } from '../db/index.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import { type CheckProject, type ReleaseCheckReport, runReleaseChecks } from './release-checks.ts';
import { diffChanges,type DiffRow } from './release-diff.ts';
import {
  buildSnapshot,
  compareText,
  draftSetChecksum,
  type LatestChannel,
  type PreviousItem,
  releaseChecksum,
  type Snapshot,
} from './release-doc.ts';

/** The head row as the publish lock helpers return it (S5 P5). Derived, so this module needs no db internals. */
type LockedReleaseHead = Awaited<ReturnType<StudioTx['lockExistingReleaseHead']>>;

// S5 P9a: the owner's review of the next release (design sections 2.1, 2.2, 2.6, 4). Read only: it
// writes nothing, and it takes no lock that publish would not take.
//
// readReleaseSnapshot is the one read-and-compute path that publish (P7) will also use. It takes the
// locks in publish's order (head, projects, latest channels, drafts, then the latest release and its
// items), builds the snapshot, runs the checks on the same full project list, and returns the
// draft-set and release checksums. Publish compares the body's draftSetChecksum with the one computed
// here, so the review and the publish cannot disagree.

const REVIEW_TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

/** The latest release is not the one the head names, or its items do not hash to its manifest. Read-only: no OpsError row here (P10). */
export class ReleaseReviewIntegrityError extends Error {
  readonly code = 'RELEASE_INTEGRITY' as const;

  constructor() {
    super('release integrity: head, release row or items do not match');
    this.name = 'ReleaseReviewIntegrityError';
  }
}

export type ReleaseSnapshotRead = {
  head: LockedReleaseHead;
  projects: CheckProject[];
  channels: LatestChannel[];
  snapshot: Snapshot;
  checks: ReleaseCheckReport;
  draftSetChecksum: string;
  releaseChecksum: string;
};

export type ReviewChange = {
  kind: string;
  scope: string;
  key: string;
  type: 'added' | 'changed' | 'removed';
  draftId: string;
  revision: number;
};

export type ReleaseReview = {
  head: { seq: number; releaseId: string | null };
  canPublish: boolean;
  draftSetChecksum: string;
  releaseChecksum: string;
  itemCount: number;
  sizeBytes: number;
  changes: ReviewChange[];
  diff: DiffRow[];
  checks: ReleaseCheckReport;
  /** Every `latest` channel of an active project: each one moves to the new release on publish. */
  channels: LatestChannel[];
};

export type ReviewCtx = { db: StudioDb; actor: AuthenticatedActor };

// The latest release's items, read under the head lock. The release must be the one the head names (exact
// id compare: the column is case-insensitive) and at the head's seq. Its item rows are counted against
// itemCount by lockReleaseItems, and the manifest must hash to Release.checksum. Each doc is checked
// against its blobChecksum by buildSnapshot.
async function readLatestItems(tx: StudioTx, head: LockedReleaseHead): Promise<PreviousItem[]> {
  if (head.releaseId === null) {
    if (head.seq !== 0) throw new ReleaseReviewIntegrityError();
    return [];
  }
  const release = await tx.lockReleaseById(head.releaseId);
  if (release === null || release.id !== head.releaseId || release.seq !== head.seq) {
    throw new ReleaseReviewIntegrityError();
  }
  const items = await tx.lockReleaseItems(release.id, release.itemCount);
  const manifest = releaseChecksum(
    items.map((item) => ({ kind: item.kind, scope: item.scope, key: item.key, checksum: item.blobChecksum })),
  );
  if (manifest !== release.checksum) throw new ReleaseReviewIntegrityError();
  return items;
}

/**
 * Reads everything publish needs to decide, in publish's lock order, and computes the snapshot and checks.
 * The caller takes the head lock first (review: lockExistingReleaseHead; publish: lockReleaseHead) and passes
 * the head in, so the order is head, projects, channels, drafts, latest release and items. Nothing is written.
 */
export async function readReleaseSnapshot(tx: StudioTx, head: LockedReleaseHead): Promise<ReleaseSnapshotRead> {
  const projects = await tx.lockAllProjects();
  const channels = await tx.lockLatestChannels();
  const drafts = await tx.lockAllDrafts();
  const previousItems = await readLatestItems(tx, head);

  const checkProjects: CheckProject[] = projects.map((project) => ({
    key: project.key,
    status: project.status,
    packageVersion: project.packageVersion,
  }));
  const snapshot = buildSnapshot({
    drafts: drafts.map(({ id, kind, scope, key, doc, revision }) => ({ id, kind, scope, key, doc, revision })),
    previousItems,
    projects: checkProjects.map(({ key, status }) => ({ key, status })),
  });
  const checks = runReleaseChecks({ snapshot, projects: checkProjects });
  const latest: LatestChannel[] = channels.map(({ projectKey, channelName, releaseId }) => ({
    projectKey,
    channelName,
    releaseId,
  }));
  return {
    head,
    projects: checkProjects,
    channels: latest,
    snapshot,
    checks,
    draftSetChecksum: draftSetChecksum({ baseSeq: head.seq, checksumDrafts: snapshot.checksumDrafts, channels: latest }),
    releaseChecksum: releaseChecksum(snapshot.items),
  };
}

function sortedChannels(channels: LatestChannel[]): LatestChannel[] {
  return [...channels].sort(
    (a, b) => compareText(a.projectKey, b.projectKey) || compareText(a.channelName, b.channelName),
  );
}

function toReview(read: ReleaseSnapshotRead): ReleaseReview {
  const { snapshot, checks } = read;
  return {
    head: { seq: read.head.seq, releaseId: read.head.releaseId },
    canPublish: checks.blocking.length === 0,
    draftSetChecksum: read.draftSetChecksum,
    releaseChecksum: read.releaseChecksum,
    itemCount: snapshot.itemCount,
    sizeBytes: snapshot.sizeBytes,
    changes: snapshot.changes.map(({ kind, scope, key, type, draftId, revision }) => ({
      kind,
      scope,
      key,
      type,
      draftId,
      revision,
    })),
    diff: diffChanges(snapshot.changes),
    checks,
    channels: sortedChannels(read.channels),
  };
}

/**
 * The owner's release review (S5 P9a). One read-only transaction; owner only. `can()` runs before any read,
 * so a member gets the same FORBIDDEN whatever the data holds. The route checks the same action first.
 */
export async function readReleaseReview(ctx: ReviewCtx): Promise<ReleaseReview> {
  if (!can(ctx.actor, 'release.publish')) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
  return ctx.db.$transaction(async (tx) => {
    const head = await tx.lockExistingReleaseHead();
    return toReview(await readReleaseSnapshot(tx, head));
  }, REVIEW_TX_OPTIONS);
}
