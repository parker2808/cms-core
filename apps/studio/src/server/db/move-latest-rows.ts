import type { Prisma } from '../../generated/prisma/client.ts';

export type MovedLatestChannel = {
  projectKey: string;
  channelName: string;
  fromRelease: string | null;
};

const ACTIVE_STATUS = 'active';
const LATEST_POLICY = 'latest';
const MOVE_COUNT_MISMATCH = 'move-latest: updated channel count differs from the locked rows';

type LockedLatestRow = {
  id: string;
  projectKey: string;
  channelName: string;
  fromRelease: string | null;
};

/**
 * Points every `latest` channel of an active project that is not already on `releaseId` at it.
 * Runs on the caller's transaction. Locks the active Project rows (ORDER BY id, FOR UPDATE), then
 * the matching latest Channel rows (FOR UPDATE), then writes with one raw UPDATE that repeats the
 * locking read's predicate (S5 P4, design R1.1). The UPDATE is a current read, so it sees a channel
 * committed after this transaction began. Prisma's updateMany is not used: it selects the ids from
 * the transaction snapshot first and would update fewer rows than the locks cover. The affected-row
 * count must equal the locked rows (each matched row changes, so the count is the same with or
 * without the found-rows flag), else the call throws and nothing is recorded. Pinned channels,
 * archived projects and channels already on the release are neither locked nor written. Zero
 * matching rows: no update. Sets updatedById and updatedAt (UTC, as Prisma stores them). No audit or
 * history rows here (S3 P17; S5 P4 writes history in move-latest.ts).
 */
export async function moveLatestRowsOnTransaction(
  tx: Prisma.TransactionClient,
  releaseId: string,
  actorId: string,
): Promise<MovedLatestChannel[]> {
  await tx.$queryRaw`
    SELECT \`id\`
    FROM \`Project\`
    WHERE \`status\` = ${ACTIVE_STATUS}
    ORDER BY \`id\`
    FOR UPDATE`;
  const rows = await tx.$queryRaw<LockedLatestRow[]>`
    SELECT \`Channel\`.\`id\`, \`Project\`.\`key\` AS \`projectKey\`,
      \`Channel\`.\`name\` AS \`channelName\`, \`Channel\`.\`releaseId\` AS \`fromRelease\`
    FROM \`Channel\`
    INNER JOIN \`Project\` ON \`Project\`.\`id\` = \`Channel\`.\`projectId\`
    WHERE \`Project\`.\`status\` = ${ACTIVE_STATUS}
      AND \`Channel\`.\`policy\` = ${LATEST_POLICY}
      AND (\`Channel\`.\`releaseId\` IS NULL OR \`Channel\`.\`releaseId\` <> ${releaseId})
    ORDER BY \`Channel\`.\`id\`
    FOR UPDATE`;
  if (rows.length === 0) return [];
  const changed = await tx.$executeRaw`
    UPDATE \`Channel\` INNER JOIN \`Project\` ON \`Project\`.\`id\` = \`Channel\`.\`projectId\`
    SET \`Channel\`.\`releaseId\` = ${releaseId},
      \`Channel\`.\`revision\` = \`Channel\`.\`revision\` + 1,
      \`Channel\`.\`updatedById\` = ${actorId},
      \`Channel\`.\`updatedAt\` = UTC_TIMESTAMP(3)
    WHERE \`Project\`.\`status\` = ${ACTIVE_STATUS}
      AND \`Channel\`.\`policy\` = ${LATEST_POLICY}
      AND (\`Channel\`.\`releaseId\` IS NULL OR \`Channel\`.\`releaseId\` <> ${releaseId})`;
  if (changed !== rows.length) throw new Error(MOVE_COUNT_MISMATCH);
  return rows.map((row) => ({
    projectKey: row.projectKey,
    channelName: row.channelName,
    fromRelease: row.fromRelease,
  }));
}
