import type { Prisma } from '../../generated/prisma/client.ts';

export type MovedLatestChannel = {
  projectKey: string;
  channelName: string;
  fromRelease: string | null;
};

const ACTIVE_STATUS = 'active';
const LATEST_POLICY = 'latest';

type LockedLatestRow = {
  id: string;
  projectKey: string;
  channelName: string;
  fromRelease: string | null;
};

/**
 * Points every `latest` channel of an active project that is not already on `releaseId` at it.
 * Runs on the caller's transaction. Locks the active Project rows (ORDER BY id, FOR UPDATE), then
 * the matching latest Channel rows (FOR UPDATE), then writes one updateMany over the locked channel
 * ids. Pinned channels, archived projects and channels already on the release are neither locked
 * nor written. Zero matching rows: no update. Decides only from the rows the locking reads returned
 * (TiDB plain reads use the transaction-start snapshot). No audit or history rows here (S3 P17).
 */
export async function moveLatestRowsOnTransaction(
  tx: Prisma.TransactionClient,
  releaseId: string,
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
  await tx.channel.updateMany({
    where: { id: { in: rows.map((row) => row.id) } },
    data: { releaseId, revision: { increment: 1 } },
  });
  return rows.map((row) => ({
    projectKey: row.projectKey,
    channelName: row.channelName,
    fromRelease: row.fromRelease,
  }));
}
