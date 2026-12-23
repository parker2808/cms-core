import type { Prisma } from '../../generated/prisma/client.ts';

export type LockedProject = {
  id: string;
  key: string;
  name: string;
  status: string;
  archivedAt: Date | null;
};

export type LockedChannel = {
  id: string;
  projectId: string;
  name: string;
  policy: string;
  releaseId: string | null;
  revision: number;
};

export type ProjectLock = { project: LockedProject; channels: LockedChannel[] };

type ProjectLockTx = Pick<Prisma.TransactionClient, '$queryRaw'>;

/**
 * Locks the project row, then its channel rows, on the caller's transaction. Returns null for an
 * unknown key. Callers decide only from the rows returned here: TiDB plain reads use the
 * transaction-start snapshot and can be stale.
 */
export async function lockProjectOnTransaction(
  tx: ProjectLockTx,
  key: string,
): Promise<ProjectLock | null> {
  const projects = await tx.$queryRaw<LockedProject[]>`
    SELECT \`id\`, \`key\`, \`name\`, \`status\`, \`archivedAt\`
    FROM \`Project\`
    WHERE \`key\` = ${key}
    FOR UPDATE`;
  const project = projects[0];
  if (!project) return null;
  const channels = await tx.$queryRaw<LockedChannel[]>`
    SELECT \`id\`, \`projectId\`, \`name\`, \`policy\`, \`releaseId\`, \`revision\`
    FROM \`Channel\`
    WHERE \`projectId\` = ${project.id}
    ORDER BY \`id\`
    FOR UPDATE`;
  return { project, channels };
}
