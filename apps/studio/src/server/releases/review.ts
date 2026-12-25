import { type AuthenticatedActor, can } from '../auth/policy.ts';
import type { StudioDb } from '../db/index.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import type { ReleaseCheckReport } from './release-checks.ts';
import { diffChanges, type DiffRow } from './release-diff.ts';
import { compareText, type LatestChannel, ReleaseDataError } from './release-doc.ts';
import {
  computeReleaseSnapshot,
  plainReleaseReader,
  readReleaseInputs,
  type ReleaseHeadRow,
  ReleaseReviewIntegrityError,
} from './release-snapshot.ts';

// S5 P9a: the owner's review of the next release (design sections 2.2, 2.6, 4). Read only.
//
// The reads are plain snapshot reads (plainReleaseReader) in ONE transaction, so the review is one
// consistent view. It takes no FOR UPDATE lock, so it never waits on a save or a publish, and it writes
// nothing. The pure computation runs after the transaction ends. Publish (P7) runs the same computation
// on the locking reader inside its own write transaction, so a stale review is refused there by the
// draft-set checksum.

const REVIEW_TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

export type ReviewChange = {
  kind: string;
  scope: string;
  key: string;
  type: 'added' | 'changed' | 'removed';
  draftId: string;
  revision: number;
};

export type ReleaseReview = {
  head: ReleaseHeadRow;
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

/** One token document of a snapshot, as the before and after sample reads it (S5 U1b). */
export type ReviewSampleDoc = { kind: string; scope: string; key: string; doc: unknown };

/**
 * What the before and after sample needs, from the same transaction as the review (S5 U1b). `before` is the
 * latest release's items, `after` the next snapshot's items. `projects` gives each project's name for the labels.
 */
export type ReviewSampleSource = {
  before: ReviewSampleDoc[];
  after: ReviewSampleDoc[];
  projects: { key: string; name: string }[];
};

export type ReleaseReviewRead = { review: ReleaseReview; sample: ReviewSampleSource };

function releaseIntegrityCode(error: unknown): string | null {
  if (error instanceof ReleaseReviewIntegrityError) return error.code;
  if (error instanceof ReleaseDataError) return error.code;
  if (error instanceof Error && 'code' in error && error.code === 'RELEASE_ITEMS_MISMATCH') {
    return 'RELEASE_ITEMS_MISMATCH';
  }
  return null;
}

/**
 * The code an integrity failure logs, or null for any other error. It is the stable code without its
 * RELEASE_ prefix: the structured logger redacts any 20+ character identifier as a token, and a code that
 * long would be hidden. Only the code is logged, never a value.
 */
export function releaseIntegrityLogCode(error: unknown): string | null {
  const code = releaseIntegrityCode(error);
  return code === null ? null : code.replace(/^RELEASE_/, '');
}

function sortedChannels(channels: LatestChannel[]): LatestChannel[] {
  return [...channels].sort(
    (a, b) => compareText(a.projectKey, b.projectKey) || compareText(a.channelName, b.channelName),
  );
}

/**
 * The owner's release review (S5 P9a) with the sample source (S5 U1b). `can()` runs before any read, so a member
 * gets the same FORBIDDEN whatever the data holds. The route checks the same action first. Everything the
 * review and the sample show comes from one read-only transaction of plain reads, and the computation runs after
 * it has ended.
 */
export async function readReleaseReviewRead(ctx: ReviewCtx): Promise<ReleaseReviewRead> {
  if (!can(ctx.actor, 'release.publish')) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
  const inputs = await ctx.db.$transaction(
    (tx) => readReleaseInputs(plainReleaseReader(tx)),
    REVIEW_TX_OPTIONS,
  );
  const read = computeReleaseSnapshot(inputs);
  const review: ReleaseReview = {
    head: read.head,
    canPublish: read.checks.blocking.length === 0,
    draftSetChecksum: read.draftSetChecksum,
    releaseChecksum: read.releaseChecksum,
    itemCount: read.snapshot.itemCount,
    sizeBytes: read.snapshot.sizeBytes,
    changes: read.snapshot.changes.map(({ kind, scope, key, type, draftId, revision }) => ({
      kind,
      scope,
      key,
      type,
      draftId,
      revision,
    })),
    diff: diffChanges(read.snapshot.changes),
    checks: read.checks,
    channels: sortedChannels(read.channels),
  };
  return {
    review,
    sample: {
      before: inputs.items.map(({ kind, scope, key, doc }) => ({ kind, scope, key, doc })),
      after: read.snapshot.items.map(({ kind, scope, key, doc }) => ({ kind, scope, key, doc })),
      // The plain reader selects each project's name. Every project of the review has one.
      projects: inputs.projects.flatMap((project) =>
        project.name === undefined ? [] : [{ key: project.key, name: project.name }],
      ),
    },
  };
}

/** The owner's release review (S5 P9a). The API route answers this value unchanged. */
export async function readReleaseReview(ctx: ReviewCtx): Promise<ReleaseReview> {
  return (await readReleaseReviewRead(ctx)).review;
}
