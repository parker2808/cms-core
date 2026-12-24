import type { Prisma } from '../../generated/prisma/client.ts';

export type LockedPublishProject = { id: string; key: string; status: string; packageVersion: string | null };

export type LockedPublishChannel = { projectKey: string; channelName: string; releaseId: string | null };

export type LockedPublishDraft = {
  id: string;
  kind: string;
  scope: string;
  key: string;
  doc: unknown;
  revision: number;
};

type PublishLockTx = Pick<Prisma.TransactionClient, '$queryRaw'>;

const ACTIVE_STATUS = 'active';
const LATEST_POLICY = 'latest';

/**
 * Locks every Project row, archived ones included, in id order (S5 design 3). Publish locks all of them
 * so that an archive or a restore cannot change a project's status while the publish runs. Current
 * read: a project created after this transaction began is not visible to a plain read, so the caller
 * takes the status from these rows only. packageVersion is read here too, so review and publish run
 * the release checks on the same full list (S5 P9a).
 */
export async function lockAllProjectsOnTransaction(tx: PublishLockTx): Promise<LockedPublishProject[]> {
  return tx.$queryRaw<LockedPublishProject[]>`
    SELECT \`id\`, \`key\`, \`status\`, \`packageVersion\`
    FROM \`Project\`
    ORDER BY \`id\`
    FOR UPDATE`;
}

/**
 * Locks the `latest` channels of active projects in id order and returns their current pointers (R1.3
 * item 2). The predicate is the move-latest predicate without the release-id clause: a channel already
 * on the newest release is still in the draft-set checksum, so it is locked too. Called after the
 * project locks, so the order is head, projects, channels, drafts.
 */
export async function lockLatestChannelsOnTransaction(tx: PublishLockTx): Promise<LockedPublishChannel[]> {
  return tx.$queryRaw<LockedPublishChannel[]>`
    SELECT \`Project\`.\`key\` AS \`projectKey\`, \`Channel\`.\`name\` AS \`channelName\`,
      \`Channel\`.\`releaseId\` AS \`releaseId\`
    FROM \`Channel\`
    INNER JOIN \`Project\` ON \`Project\`.\`id\` = \`Channel\`.\`projectId\`
    WHERE \`Project\`.\`status\` = ${ACTIVE_STATUS}
      AND \`Channel\`.\`policy\` = ${LATEST_POLICY}
    ORDER BY \`Channel\`.\`id\`
    FOR UPDATE`;
}

/**
 * Locks every Draft row in id order and returns each with its stored document parsed from CAST text.
 * Publish needs every draft row current, not only the ones it changes, because an unchanged draft can
 * still be edited by a save that is waiting for the same lock.
 */
export async function lockAllDraftsOnTransaction(tx: PublishLockTx): Promise<LockedPublishDraft[]> {
  const rows = await tx.$queryRaw<Array<Omit<LockedPublishDraft, 'doc'> & { doc: string }>>`
    SELECT \`id\`, \`kind\`, \`scope\`, \`key\`, CAST(\`doc\` AS CHAR) AS \`doc\`, \`revision\`
    FROM \`Draft\`
    ORDER BY \`id\`
    FOR UPDATE`;
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    scope: row.scope,
    key: row.key,
    doc: JSON.parse(row.doc),
    revision: row.revision,
  }));
}
