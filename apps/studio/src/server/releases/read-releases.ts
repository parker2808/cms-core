import { canonicalStringify } from '@parker2808/cms-core/release';
import { z } from 'zod';

import { type AuthenticatedActor, can, isWorkspaceOwner } from '../auth/policy.ts';
import type { StudioDb, StudioTx } from '../db/index.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import { writeStructuredLog } from '../structured-log.ts';
import { SHARED_SCOPE } from '../tokens/read-tokens.ts';
import { isReleaseIntegrityError, recordReleaseIntegrityFailure } from './integrity.ts';
import { diffDocs, type DiffRow } from './release-diff.ts';
import { compareText, hashCanonical, releaseChecksum, ReleaseDataError } from './release-doc.ts';
import { ReleaseReviewIntegrityError } from './release-snapshot.ts';
import { releaseIntegrityLogCode } from './review.ts';

// S5 P10 (design 2.6, P8-R24): the history reads. The list, one release and a diff of two releases.
//
// Visibility. An owner sees every item. Any other signed-in actor with at least one project assignment sees
// only the shared items and the items of the projects they are assigned (the scope is the project key). An
// unassigned member gets 404 before any read (defineRoute, then the check here). Everything a non-owner sees
// is computed AFTER that filter: itemCount, sizeBytes, the changed count, the diff rows and the channel lists.
// notes, checksum and createdById are the owner's only, and are left out of the object for anyone else, so a
// count or a free-text note can never reveal another project.
//
// Verification. Every blob read checks sha256(canonical doc) against its checksum. Every release read checks the
// manifest checksum and sizeBytes against the items it read. A mismatch throws a coded integrity error. The
// transaction rolls back, and only then is the OpsError and audit row written (P7's writer, R2.3); the caller
// still answers 500.
//
// One consistent view. Each request runs one transaction of plain reads (no lock), so every read sees the same
// snapshot. Pages are cursor by seq (newest first, 20 per page).

export const RELEASE_PAGE_SIZE = 20;

const READ_TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;

// Strict route input. The release id column is case-insensitive, so the id is only checked for shape here; the
// service compares the stored id exactly and answers 404 for anything else.
const RELEASE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CURSOR_RE = /^[1-9][0-9]{0,8}$/;

export const releaseIdParamSchema = z.string().regex(RELEASE_ID_RE);

export const releaseListQuerySchema = z
  .object({
    cursor: z
      .string()
      .regex(CURSOR_RE)
      .transform((value) => Number(value))
      .optional(),
  })
  .strict();

export type ReleaseReadCtx = {
  db: StudioDb;
  actor: AuthenticatedActor;
  requestId: string;
  clientIp: string | null;
  /** The route path, for the structured log of an integrity failure. */
  route: string;
};

export type ReleaseChannelRef = { projectKey: string; name: string; policy: string };

/** One release as the list and the detail show it. notes, checksum and createdById are the owner's only. */
export type ReleaseSummary = {
  id: string;
  seq: number;
  createdAt: Date;
  minPackage: string;
  itemCount: number;
  sizeBytes: number;
  channels: ReleaseChannelRef[];
  notes?: string | null;
  checksum?: string;
  createdById?: string;
};

export type ReleaseListPage = { releases: ReleaseSummary[]; nextCursor: number | null };

export type ReleaseItemView = { kind: string; scope: string; key: string; doc: unknown };

export type ReleaseDetail = ReleaseSummary & { items: ReleaseItemView[] };

/** `before` is the release in the path (`[id]`), `after` is the one it is compared with (`[other]`). */
export type ReleaseDiff = {
  before: { id: string; seq: number };
  after: { id: string; seq: number };
  changedItems: number;
  rows: DiffRow[];
};

type ReleaseRecord = NonNullable<Awaited<ReturnType<StudioTx['readReleaseRecord']>>>;
type ReleaseItem = Awaited<ReturnType<StudioTx['readReleaseItems']>>[number];

/** Owner: everything. Anyone else: the shared scope and the scopes of their assigned projects, nothing more. */
type Visibility = { owner: true } | { owner: false; projectIds: string[]; scopes: ReadonlySet<string> };

function assertReadable(actor: AuthenticatedActor): void {
  // Unassigned members are 404 here as on the route, so the answer never says that a release exists.
  if (!can(actor, 'project.read', { scope: 'shared' })) throw new StudioHandlerError({ code: 'NOT_FOUND' });
}

async function readVisibility(tx: StudioTx, actor: AuthenticatedActor): Promise<Visibility> {
  if (isWorkspaceOwner(actor)) return { owner: true };
  // actor.projects is keyed by project id, and a release item is keyed by project key: map the assigned ids to keys.
  const rows = await tx.project.findMany({
    where: { id: { in: Object.keys(actor.projects) } },
    select: { id: true, key: true },
  });
  return {
    owner: false,
    projectIds: rows.map((row) => row.id),
    scopes: new Set([SHARED_SCOPE, ...rows.map((row) => row.key)]),
  };
}

function visibleItems(items: ReleaseItem[], visibility: Visibility): ReleaseItem[] {
  return visibility.owner ? items : items.filter((item) => visibility.scopes.has(item.scope));
}

/** The bytes of a doc as the release stores them: UTF-8 of its canonical JSON (sizeBytes, R2.1 item 5). */
function docBytes(doc: unknown): number {
  return Buffer.byteLength(canonicalStringify(doc), 'utf8');
}

/**
 * Reads one release's items and verifies them: every blob against its checksum, then the manifest checksum and the
 * total size against the release row. The observer records the seq of the release being read, for the integrity
 * record.
 */
async function readVerifiedItems(
  tx: StudioTx,
  record: ReleaseRecord,
  observe: (seq: number) => void,
): Promise<ReleaseItem[]> {
  observe(record.seq);
  const items = await tx.readReleaseItems(record.id, record.itemCount);
  let bytes = 0;
  for (const item of items) {
    if (hashCanonical(item.doc) !== item.blobChecksum) throw new ReleaseDataError('BLOB_CHECKSUM');
    bytes += docBytes(item.doc);
  }
  const manifest = releaseChecksum(
    items.map((item) => ({ kind: item.kind, scope: item.scope, key: item.key, checksum: item.blobChecksum })),
  );
  if (manifest !== record.checksum || bytes !== record.sizeBytes) {
    throw new ReleaseReviewIntegrityError('RELEASE_MANIFEST_MISMATCH');
  }
  return items;
}

/**
 * The channels that point at each release, filtered to the viewer's projects in the query (not after it), so a
 * non-owner's channel list cannot include another project's channel. Sorted by project key, then channel name.
 */
async function readChannelsOn(
  tx: StudioTx,
  releaseIds: string[],
  visibility: Visibility,
): Promise<Map<string, ReleaseChannelRef[]>> {
  const byRelease = new Map<string, ReleaseChannelRef[]>();
  if (releaseIds.length === 0) return byRelease;
  const rows = await tx.channel.findMany({
    where: {
      releaseId: { in: releaseIds },
      ...(visibility.owner ? {} : { projectId: { in: visibility.projectIds } }),
    },
    select: { name: true, policy: true, releaseId: true, project: { select: { key: true } } },
  });
  for (const row of rows) {
    if (row.releaseId === null) continue;
    const list = byRelease.get(row.releaseId) ?? [];
    list.push({ projectKey: row.project.key, name: row.name, policy: row.policy });
    byRelease.set(row.releaseId, list);
  }
  for (const list of byRelease.values()) {
    list.sort((a, b) => compareText(a.projectKey, b.projectKey) || compareText(a.name, b.name));
  }
  return byRelease;
}

/**
 * The list or detail object of one release. For a non-owner, itemCount and sizeBytes are those of the visible
 * items (computed after the filter), and the owner-only fields are not set at all.
 */
function summarize(
  record: ReleaseRecord,
  shown: ReleaseItem[],
  visibility: Visibility,
  channels: ReleaseChannelRef[],
): ReleaseSummary {
  const summary: ReleaseSummary = {
    id: record.id,
    seq: record.seq,
    createdAt: record.createdAt,
    minPackage: record.minPackage,
    itemCount: visibility.owner ? record.itemCount : shown.length,
    sizeBytes: visibility.owner ? record.sizeBytes : shown.reduce((sum, item) => sum + docBytes(item.doc), 0),
    channels,
  };
  if (visibility.owner) {
    summary.notes = record.notes;
    summary.checksum = record.checksum;
    summary.createdById = record.createdById;
  }
  return summary;
}

/** The row with exactly this id, or 404. The stored id is compared exactly (the column is case-insensitive). */
async function readExactRelease(tx: StudioTx, id: string): Promise<ReleaseRecord> {
  const record = await tx.readReleaseRecord(id);
  if (record === null || record.id !== id) throw new StudioHandlerError({ code: 'NOT_FOUND' });
  return record;
}

/**
 * Runs one read transaction. An integrity failure is recorded after the transaction has rolled back (R2.3): the
 * OpsError and audit rows are written on their own, and the error is rethrown so the route answers 500.
 */
async function readInTransaction<T>(
  ctx: ReleaseReadCtx,
  run: (tx: StudioTx, observe: (seq: number) => void) => Promise<T>,
): Promise<T> {
  const observed = { seq: 0 };
  try {
    return await ctx.db.$transaction(
      (tx) => run(tx, (seq) => { observed.seq = seq; }),
      READ_TX_OPTIONS,
    );
  } catch (error) {
    if (isReleaseIntegrityError(error)) {
      writeStructuredLog({
        level: 'error',
        event: 'studio.release.integrity',
        requestId: ctx.requestId,
        route: ctx.route,
        actor: ctx.actor.memberId,
        status: 500,
        code: releaseIntegrityLogCode(error),
      });
      await recordReleaseIntegrityFailure(
        {
          db: ctx.db,
          actorId: ctx.actor.memberId,
          requestId: ctx.requestId,
          clientIp: ctx.clientIp,
          at: new Date(),
        },
        observed.seq,
      );
    }
    throw error;
  }
}

/** One page of releases, newest first, after the cursor (the seq of the last row of the previous page). */
export async function listReleases(
  ctx: ReleaseReadCtx,
  input: { cursor: number | null },
): Promise<ReleaseListPage> {
  assertReadable(ctx.actor);
  return readInTransaction(ctx, async (tx, observe) => {
    const visibility = await readVisibility(tx, ctx.actor);
    const fetched = await tx.readReleasePage(input.cursor);
    const page = fetched.slice(0, RELEASE_PAGE_SIZE);
    const channels = await readChannelsOn(
      tx,
      page.map((record) => record.id),
      visibility,
    );
    const releases: ReleaseSummary[] = [];
    for (const record of page) {
      const items = await readVerifiedItems(tx, record, observe);
      releases.push(
        summarize(record, visibleItems(items, visibility), visibility, channels.get(record.id) ?? []),
      );
    }
    const last = page.at(-1);
    return {
      releases,
      nextCursor: fetched.length > RELEASE_PAGE_SIZE && last !== undefined ? last.seq : null,
    };
  });
}

/** One release with its visible items and their documents. Unknown and unreadable ids are the same 404. */
export async function getRelease(ctx: ReleaseReadCtx, id: string): Promise<ReleaseDetail> {
  assertReadable(ctx.actor);
  return readInTransaction(ctx, async (tx, observe) => {
    const visibility = await readVisibility(tx, ctx.actor);
    const record = await readExactRelease(tx, id);
    const items = await readVerifiedItems(tx, record, observe);
    const channels = await readChannelsOn(tx, [record.id], visibility);
    const shown = visibleItems(items, visibility);
    return {
      ...summarize(record, shown, visibility, channels.get(record.id) ?? []),
      items: shown.map(({ kind, scope, key, doc }) => ({ kind, scope, key, doc })),
    };
  });
}

function identityOf(item: { kind: string; scope: string; key: string }): string {
  return JSON.stringify([item.kind, item.scope, item.key]);
}

/**
 * What changed from release `id` to release `other`, over the items the viewer can see. An item is changed when its
 * blob checksum differs, including added (absent before) and removed (absent after). The rows are the flat text diff
 * of each changed item, in (kind, scope, key) order.
 */
export async function diffReleases(ctx: ReleaseReadCtx, id: string, other: string): Promise<ReleaseDiff> {
  assertReadable(ctx.actor);
  return readInTransaction(ctx, async (tx, observe) => {
    const visibility = await readVisibility(tx, ctx.actor);
    const before = await readExactRelease(tx, id);
    const beforeItems = visibleItems(await readVerifiedItems(tx, before, observe), visibility);
    const after = await readExactRelease(tx, other);
    const afterItems = visibleItems(await readVerifiedItems(tx, after, observe), visibility);

    const beforeByIdentity = new Map(beforeItems.map((item) => [identityOf(item), item]));
    const afterByIdentity = new Map(afterItems.map((item) => [identityOf(item), item]));
    const identities = [...new Map([...beforeItems, ...afterItems].map((item) => [identityOf(item), item])).values()].sort(
      (a, b) => compareText(a.kind, b.kind) || compareText(a.scope, b.scope) || compareText(a.key, b.key),
    );

    let changedItems = 0;
    const rows: DiffRow[] = [];
    for (const item of identities) {
      const identity = identityOf(item);
      const from = beforeByIdentity.get(identity);
      const to = afterByIdentity.get(identity);
      if ((from?.blobChecksum ?? null) === (to?.blobChecksum ?? null)) continue;
      changedItems += 1;
      rows.push(...diffDocs(item.scope, item.key, from?.doc ?? null, to?.doc ?? null));
    }
    return {
      before: { id: before.id, seq: before.seq },
      after: { id: after.id, seq: after.seq },
      changedItems,
      rows,
    };
  });
}
