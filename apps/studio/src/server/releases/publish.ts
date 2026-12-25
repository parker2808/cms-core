import type { TokenSetDoc } from '@parker2808/cms-core/release';
import { z } from 'zod';

import { appendAuditLog } from '../audit/audit-repository.ts';
import { can } from '../auth/policy.ts';
import type { StudioDb, StudioTx } from '../db/index.ts';
import { isBusyDbError, isRetryableBusyDbError } from '../http/api-response.ts';
import type { ServiceCtx } from '../projects/create-project.ts';
import { moveLatestForPublish } from '../projects/move-latest.ts';
import { StudioHandlerError } from '../projects/service-error.ts';
import { isReleaseIntegrityError, recordReleaseIntegrityFailure } from './integrity.ts';
import {
  hashCanonical,
  MIN_PACKAGE,
  normalizeNotes,
  projectChecksums,
  publishBodyHash,
  releaseChecksum,
  ReleaseDataError,
  type SnapshotItem,
} from './release-doc.ts';
import {
  computeReleaseSnapshot,
  lockingReleaseReader,
  readReleaseInputs,
  ReleaseReviewIntegrityError,
} from './release-snapshot.ts';

// S5 P7 (design 2.3, R1.2 to R1.3, R2.3, R2.4): publish one release. One write transaction, with the
// head lock first. Every read inside it is a locking read, so a publish that waited on the head sees the
// release the winner wrote. The guarded writes are raw SQL with counted rows (advanceReleaseHead, the
// channel move), because Prisma updateMany is not a compare-and-swap.

export const PUBLISH_MAX_WAIT_MS = 5000;
const TIMEOUT_FLOOR_MS = 10000;
const TIMEOUT_PER_ROW_MS = 10;
const TIMEOUT_CAP_MS = 18000;
/** A busy first attempt is retried only while at least this little time has passed (design R1.3 item 5). */
const RETRY_WINDOW_MS = 15000;
const SIZING_TX_OPTIONS = { maxWait: 5000, timeout: 10000 } as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHECKSUM_RE = /^[0-9a-f]{64}$/;

const publishInputSchema = z.object({
  idempotencyKey: z.string().regex(UUID_RE, 'Idempotency-Key must be a lowercase UUID'),
  draftSetChecksum: z.string().regex(CHECKSUM_RE),
  notes: z.string().max(2000).nullish(),
});

export type PublishCtx = Pick<ServiceCtx, 'db' | 'actor' | 'requestId' | 'clientIp' | 'now'>;

export type PublishInput = { idempotencyKey: string; draftSetChecksum: string; notes?: string | null };

/** `replayed` is true when the key named a release already written with the same body. */
export type PublishResult = { id: string; seq: number; replayed: boolean };

type StoredItems = Awaited<ReturnType<StudioTx['lockReleaseItems']>>;

type Attempt = {
  input: z.infer<typeof publishInputSchema>;
  bodyHash: string;
  notes: string | null;
  timeout: number;
  /** The head seq the attempt read, kept across attempts so a failure can record it (0 when none). */
  observed: { seq: number };
};

function clock(ctx: PublishCtx): Date {
  return ctx.now?.() ?? new Date();
}

function isUniqueConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

/**
 * Counts what the publish will touch, in a read-only transaction before it begins, so the timeout is sized
 * to the work (design 2.3). The counts are upper bounds; they only size the timeout.
 */
async function publishWorkSize(db: StudioDb): Promise<number> {
  return db.$transaction(async (tx: StudioTx) => {
    const head = await tx.readReleaseHead();
    const previous = head.releaseId === null ? null : await tx.readReleaseById(head.releaseId);
    const drafts = await tx.draft.findMany({ select: { id: true } });
    const channels = await tx.channel.findMany({
      where: { policy: 'latest', project: { status: 'active' } },
      select: { id: true },
    });
    return (previous?.itemCount ?? 0) + drafts.length + channels.length;
  }, SIZING_TX_OPTIONS);
}

/** One blob row per distinct checksum: createMany with skipDuplicates keeps an existing blob as it is. */
function blobRows(items: SnapshotItem[]): Array<{ checksum: string; doc: TokenSetDoc; sizeBytes: number }> {
  const rows = new Map<string, { checksum: string; doc: TokenSetDoc; sizeBytes: number }>();
  for (const item of items) {
    if (!rows.has(item.checksum)) {
      rows.set(item.checksum, { checksum: item.checksum, doc: item.doc as TokenSetDoc, sizeBytes: item.sizeBytes });
    }
  }
  return [...rows.values()];
}

/**
 * The read-back of the new release: every doc must hash to its blob checksum (this also covers blobs that
 * skipDuplicates kept), and the manifest of what was read must be the checksum that was written.
 */
function verifyStoredItems(stored: StoredItems, expectedChecksum: string): void {
  for (const item of stored) {
    if (hashCanonical(item.doc) !== item.blobChecksum) throw new ReleaseDataError('BLOB_CHECKSUM');
  }
  const manifest = releaseChecksum(
    stored.map((item) => ({ kind: item.kind, scope: item.scope, key: item.key, checksum: item.blobChecksum })),
  );
  if (manifest !== expectedChecksum) throw new ReleaseReviewIntegrityError('RELEASE_MANIFEST_MISMATCH');
}

/** One attempt: the whole transaction. Throws to roll back; nothing is written before the last check passes. */
async function runPublishAttempt(ctx: PublishCtx, attempt: Attempt): Promise<PublishResult> {
  const { input, bodyHash, notes, observed } = attempt;
  const at = clock(ctx);
  return ctx.db.$transaction(async (tx: StudioTx): Promise<PublishResult> => {
    // 1. The head lock is the first statement, so every writer that touches a release serialises on it.
    const head = await tx.lockReleaseHead();
    observed.seq = head.seq;

    // 2. Replay or refuse by key, before any draft is compared: otherwise every retry would answer 409.
    const prior = await tx.lockReleaseByIdempotencyKey(input.idempotencyKey);
    if (prior !== null) {
      if (prior.bodyHash !== bodyHash) {
        throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'idempotency_mismatch' });
      }
      return { id: prior.id, seq: prior.seq, replayed: true };
    }

    // 3 and 4. The review's reads, all locking, in lock order: projects, latest channels, drafts, then the
    // latest release by id and its items. The release row is locked after the other three, so a rollback
    // move (project, then release) cannot wait on this transaction while holding what it needs.
    const inputs = await readReleaseInputs(lockingReleaseReader(tx));
    const read = computeReleaseSnapshot(inputs);

    // 5. Checks, in design order: a stale body first, then blocking checks, then no changes.
    if (read.draftSetChecksum !== input.draftSetChecksum) {
      throw new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });
    }
    const blocking = read.checks.blocking;
    if (blocking.some((issue) => issue.code !== 'no_changes')) {
      throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'checks_failed' });
    }
    if (blocking.length > 0) {
      throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'no_changes' });
    }

    // 6. Writes. Blobs and the release row first, then the items, then a read-back of the items (a locking
    // read that verifies every stored doc), then the checksum rows, then the head.
    const { snapshot } = read;
    const nextSeq = head.seq + 1;
    const blobs = blobRows(snapshot.items);
    if (blobs.length > 0) await tx.itemBlob.createMany({ data: blobs, skipDuplicates: true });

    let created: { id: string };
    try {
      created = await tx.release.create({
        data: {
          seq: nextSeq,
          checksum: read.releaseChecksum,
          notes,
          minPackage: MIN_PACKAGE,
          itemCount: snapshot.itemCount,
          sizeBytes: snapshot.sizeBytes,
          idempotencyKey: input.idempotencyKey,
          bodyHash,
          createdById: ctx.actor.memberId,
        },
      });
    } catch (error) {
      // Backstop only: the head lock already serialises writers, so a duplicate seq or key is a lost race.
      if (isUniqueConflict(error)) throw new StudioHandlerError({ code: 'CONFLICT', reason: 'stale' });
      throw error;
    }

    if (snapshot.items.length > 0) {
      await tx.releaseItem.createMany({
        data: snapshot.items.map((item) => ({
          releaseId: created.id,
          kind: item.kind,
          scope: item.scope,
          key: item.key,
          blobChecksum: item.checksum,
        })),
      });
    }
    verifyStoredItems(await tx.lockReleaseItems(created.id, snapshot.items.length), read.releaseChecksum);

    const projectKeys = inputs.projects.map((project) => project.key);
    await tx.releaseProjectChecksum.createMany({
      data: projectChecksums(snapshot.items, projectKeys).map((row) => ({
        releaseId: created.id,
        projectKey: row.projectKey,
        checksum: row.checksum,
      })),
    });
    await tx.advanceReleaseHead(created.id, nextSeq);

    // 7. The audit row first, so the channel moves can carry its id. movedChannels is the count locked in
    // step 3, and the move must match it.
    const audit = await appendAuditLog(tx, {
      action: 'release.publish',
      outcome: 'ok',
      actorId: ctx.actor.memberId,
      targetType: 'release',
      targetId: created.id,
      requestId: ctx.requestId,
      clientIp: ctx.clientIp,
      meta: {
        releaseId: created.id,
        seq: nextSeq,
        itemCount: snapshot.itemCount,
        movedChannels: read.channels.length,
      },
      at,
    });
    const moved = await moveLatestForPublish(tx, {
      releaseId: created.id,
      actorId: ctx.actor.memberId,
      auditId: audit.id,
      at,
    });
    if (moved !== read.channels.length) {
      throw new Error('publish: moved channels differ from the locked channels');
    }
    // S6 P7: one Outbox row per moved channel with an enabled webhook, after the moves so the revisions are the new ones.
    await tx.enqueueOutbox({ event: 'release.published', releaseId: created.id });
    return { id: created.id, seq: nextSeq, replayed: false };
  }, { maxWait: PUBLISH_MAX_WAIT_MS, timeout: attempt.timeout });
}

/**
 * Publishes the next release (S5 P7). `can()` runs before any read. Retries once on a busy error, and only
 * within the retry window; a busy error that remains is a 409 busy. An integrity failure is recorded after
 * its transaction has rolled back, and the original error is rethrown so the route answers 500.
 */
export async function publishRelease(ctx: PublishCtx, body: PublishInput): Promise<PublishResult> {
  if (!can(ctx.actor, 'release.publish')) {
    throw new StudioHandlerError({ code: 'FORBIDDEN' });
  }
  const parsed = publishInputSchema.safeParse(body);
  if (!parsed.success) throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'invalid_body' });
  const input = parsed.data;
  const bodyHash = publishBodyHash({ draftSetChecksum: input.draftSetChecksum, notes: input.notes });
  const notes = normalizeNotes(input.notes);
  const startedAt = clock(ctx).getTime();
  const size = await publishWorkSize(ctx.db);
  const timeout = Math.min(TIMEOUT_CAP_MS, TIMEOUT_FLOOR_MS + TIMEOUT_PER_ROW_MS * size);
  const observed = { seq: 0 };

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await runPublishAttempt(ctx, { input, bodyHash, notes, timeout, observed });
    } catch (error) {
      const withinWindow = clock(ctx).getTime() - startedAt < RETRY_WINDOW_MS;
      if (attempt === 1 && withinWindow && isRetryableBusyDbError(error)) continue;
      if (isBusyDbError(error)) throw new StudioHandlerError({ code: 'CONFLICT', reason: 'busy' });
      if (isReleaseIntegrityError(error)) {
        await recordReleaseIntegrityFailure(
          {
            db: ctx.db,
            actorId: ctx.actor.memberId,
            requestId: ctx.requestId,
            clientIp: ctx.clientIp,
            at: clock(ctx),
          },
          observed.seq,
        );
      }
      throw error;
    }
  }
}
