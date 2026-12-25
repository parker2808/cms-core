import { type AuthenticatedActor, can } from '../auth/policy.ts';
import type { StudioDb, StudioTx } from '../db/index.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import { readReleaseReview } from './review.ts';

// S5 U4: the reads the owner's rollback and restore dialogs on /releases need, and nothing more. Owner only: the
// caller must hold release.rollback and release.publish, checked before any read. Two reads, both existing:
// the draft-set checksum from the review's own computation (readReleaseReview, the value restore compares with), and
// every channel with its revision and current pointer, read in one transaction. Nothing is written.

const READ_TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

export type OwnerActionsChannel = {
  projectKey: string;
  projectStatus: string;
  name: string;
  policy: string;
  releaseId: string | null;
  /** The seq of the release the channel points at; null when it points at none, or at a row that cannot be read. */
  releaseSeq: number | null;
  revision: number;
};

export type OwnerActionsRead = {
  /** The checksum restore sends back. Computed the way /review computes it (plain reads; restore re-checks under locks). */
  draftSetChecksum: string;
  projects: Array<{ key: string; status: string }>;
  channels: OwnerActionsChannel[];
};

export type OwnerActionsCtx = { db: StudioDb; actor: AuthenticatedActor };

async function readChannels(tx: StudioTx): Promise<{ projects: OwnerActionsRead['projects']; channels: OwnerActionsChannel[] }> {
  const projectRows = await tx.project.findMany({ select: { key: true, status: true }, orderBy: { id: 'asc' } });
  const projects = projectRows.map((project) => ({ key: project.key, status: project.status }));
  const rows = await tx.channel.findMany({
    select: { name: true, policy: true, releaseId: true, revision: true, project: { select: { key: true, status: true } } },
    orderBy: { id: 'asc' },
  });
  const seqById = new Map<string, number | null>();
  for (const row of rows) {
    if (row.releaseId === null || seqById.has(row.releaseId)) continue;
    const record = await tx.readReleaseRecord(row.releaseId);
    seqById.set(row.releaseId, record === null ? null : record.seq);
  }
  const channels = rows.map((row) => ({
    projectKey: row.project.key,
    projectStatus: row.project.status,
    name: row.name,
    policy: row.policy,
    releaseId: row.releaseId,
    releaseSeq: row.releaseId === null ? null : (seqById.get(row.releaseId) ?? null),
    revision: row.revision,
  }));
  return { projects, channels };
}

/**
 * The owner's data for the rollback and restore dialogs (S5 U4). `can()` runs before any read, so a member gets
 * FORBIDDEN whatever the data holds. A failed read throws and the page shows the dialogs as unavailable.
 */
export async function readOwnerReleaseActions(ctx: OwnerActionsCtx): Promise<OwnerActionsRead> {
  if (!can(ctx.actor, 'release.rollback') || !can(ctx.actor, 'release.publish')) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
  const review = await readReleaseReview(ctx);
  const { projects, channels } = await ctx.db.$transaction((tx) => readChannels(tx), READ_TX_OPTIONS);
  return { draftSetChecksum: review.draftSetChecksum, projects, channels };
}
