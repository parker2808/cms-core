import type { Prisma } from '../../generated/prisma/client.ts';

export type LockedReleaseHead = { releaseId: string | null; seq: number };

export type LockedRelease = {
  id: string;
  seq: number;
  checksum: string;
  idempotencyKey: string;
  bodyHash: string;
  itemCount: number;
  sizeBytes: number;
};

export type LockedReleaseItem = {
  kind: string;
  scope: string;
  key: string;
  blobChecksum: string;
  doc: unknown;
};

type ReleaseLockTx = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

const HEAD_ID = 'head';
const ITEM_COUNT_MISMATCH = 'release items: row count differs from itemCount';
const HEAD_WRITE_MISMATCH = 'release head: update did not change exactly one row';

/**
 * Creates the single ReleaseHead row when it is missing, then locks it FOR UPDATE on the caller's
 * transaction (S5 P5, design R1.2). The insert is `ON DUPLICATE KEY UPDATE id = id`, never a select
 * followed by an insert: a concurrent first create can commit between the two. The lock ends with the
 * transaction, so publish, project create and channel add serialise on this row.
 */
export async function lockReleaseHeadOnTransaction(tx: ReleaseLockTx): Promise<LockedReleaseHead> {
  await tx.$executeRaw`
    INSERT INTO \`ReleaseHead\` (\`id\`, \`seq\`) VALUES (${HEAD_ID}, 0)
    ON DUPLICATE KEY UPDATE \`id\` = \`id\``;
  const rows = await tx.$queryRaw<LockedReleaseHead[]>`
    SELECT \`releaseId\`, \`seq\`
    FROM \`ReleaseHead\`
    WHERE \`id\` = ${HEAD_ID}
    FOR UPDATE`;
  const head = rows[0];
  if (head === undefined) throw new Error(HEAD_WRITE_MISMATCH);
  return { releaseId: head.releaseId, seq: head.seq };
}

/**
 * Locking read of the head with no insert (S5 P9a review, design 2.6). Review must write nothing, so it
 * cannot use the insert-then-lock helper above. A missing row is the empty head: no release, seq 0. The
 * read takes the same FOR UPDATE lock on the same row, in the same order (head first), so review sees the
 * state publish would lock.
 */
export async function lockExistingReleaseHeadOnTransaction(tx: ReleaseLockTx): Promise<LockedReleaseHead> {
  const rows = await tx.$queryRaw<LockedReleaseHead[]>`
    SELECT \`releaseId\`, \`seq\`
    FROM \`ReleaseHead\`
    WHERE \`id\` = ${HEAD_ID}
    FOR UPDATE`;
  const head = rows[0];
  return head === undefined ? { releaseId: null, seq: 0 } : { releaseId: head.releaseId, seq: head.seq };
}

/**
 * Points the locked head at a new release. Only a raw UPDATE, with the affected-row count checked: a
 * Prisma update would select the row from the transaction snapshot first. `seq` always changes on a
 * publish, so the changed-row count equals the matched-row count whatever the driver's found-rows flag.
 * Call only while the head is locked by this transaction.
 */
export async function advanceReleaseHeadOnTransaction(
  tx: ReleaseLockTx,
  releaseId: string,
  seq: number,
): Promise<void> {
  const changed = await tx.$executeRaw`
    UPDATE \`ReleaseHead\`
    SET \`releaseId\` = ${releaseId}, \`seq\` = ${seq}
    WHERE \`id\` = ${HEAD_ID}`;
  if (changed !== 1) throw new Error(HEAD_WRITE_MISMATCH);
}

/**
 * Locking read of one release by id (FOR UPDATE, current read). The column is case-insensitive, so the
 * caller must compare the returned id exactly before it trusts the row (design P6, `exists`).
 */
export async function lockReleaseByIdOnTransaction(
  tx: ReleaseLockTx,
  id: string,
): Promise<LockedRelease | null> {
  const rows = await tx.$queryRaw<LockedRelease[]>`
    SELECT \`id\`, \`seq\`, \`checksum\`, \`idempotencyKey\`, \`bodyHash\`, \`itemCount\`, \`sizeBytes\`
    FROM \`Release\`
    WHERE \`id\` = ${id}
    FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * Locking read of the release that carries an idempotency key (publish replay, design 2.3 step 2).
 * Taken under the head lock, so a retry that raced the first attempt sees its committed row.
 */
export async function lockReleaseByIdempotencyKeyOnTransaction(
  tx: ReleaseLockTx,
  idempotencyKey: string,
): Promise<LockedRelease | null> {
  const rows = await tx.$queryRaw<LockedRelease[]>`
    SELECT \`id\`, \`seq\`, \`checksum\`, \`idempotencyKey\`, \`bodyHash\`, \`itemCount\`, \`sizeBytes\`
    FROM \`Release\`
    WHERE \`idempotencyKey\` = ${idempotencyKey}
    FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * Thrown when a release's item rows do not match its itemCount, which means a blob row is missing (the join drops
 * the item). `code` is stable: P7 routes it to the integrity path (R2.3) by code, not by message.
 */
export class ReleaseItemsIntegrityError extends Error {
  readonly code = 'RELEASE_ITEMS_MISMATCH' as const;

  constructor() {
    super(ITEM_COUNT_MISMATCH);
    this.name = 'ReleaseItemsIntegrityError';
  }
}

/**
 * Locking read of every item of one release, joined to its blob, in (kind, scope, key) order (R2.4).
 * No IN list and no Prisma.join: the join runs through ReleaseItem by releaseId. The row count must equal
 * the release's itemCount, else a blob row is missing and the call throws a plain Error. Each doc is
 * returned parsed from its CAST text. Callers verify each doc against its blobChecksum (publish does
 * that in the integrity path; this narrow block cannot import the hash function).
 */
export async function lockReleaseItemsOnTransaction(
  tx: ReleaseLockTx,
  releaseId: string,
  itemCount: number,
): Promise<LockedReleaseItem[]> {
  const rows = await tx.$queryRaw<Array<Omit<LockedReleaseItem, 'doc'> & { doc: string }>>`
    SELECT \`ReleaseItem\`.\`kind\`, \`ReleaseItem\`.\`scope\`, \`ReleaseItem\`.\`key\`,
      \`ReleaseItem\`.\`blobChecksum\`, CAST(\`ItemBlob\`.\`doc\` AS CHAR) AS \`doc\`
    FROM \`ReleaseItem\`
    INNER JOIN \`ItemBlob\` ON \`ItemBlob\`.\`checksum\` = \`ReleaseItem\`.\`blobChecksum\`
    WHERE \`ReleaseItem\`.\`releaseId\` = ${releaseId}
    ORDER BY \`ReleaseItem\`.\`kind\`, \`ReleaseItem\`.\`scope\`, \`ReleaseItem\`.\`key\`
    FOR UPDATE`;
  if (rows.length !== itemCount) throw new ReleaseItemsIntegrityError();
  return rows.map((row) => ({
    kind: row.kind,
    scope: row.scope,
    key: row.key,
    blobChecksum: row.blobChecksum,
    doc: JSON.parse(row.doc),
  }));
}
