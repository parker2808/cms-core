import type { Prisma } from '../../generated/prisma/client.ts';
import type { OutboxScope } from './studio-db-types.ts';

// S6 P7 (design section 6, Revision 1 R1.2 item 6, R1.3): Outbox enqueue for a pointer change. It runs on the
// caller's transaction, after the pointer write, so a rollback of the change also rolls back its rows.
//
// Lock order: release head, projects, channels, drafts, release rows, then the ProjectWebhook rows of the
// affected projects, read FOR UPDATE here. Webhook writers take the project lock first (S6 P8), so a webhook
// change cannot commit between this read and the commit of the pointer change (TiDB row O3). The row values
// (revision included) are read in this transaction, after the pointer write, so they are the new values.
//
// Two statements per target row: one locking read that picks the targets, then one insert per target. Only
// the insert writes; nothing here updates or deletes. Times come from the database clock (UTC_TIMESTAMP(3)).

type EnqueueTx = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

type EnqueueTarget = {
  id: string;
  projectId: string;
  channelName: string;
  releaseId: string;
  revision: number;
};

const ACTIVE_STATUS = 'active';
const LATEST_POLICY = 'latest';

/**
 * Enqueues one Outbox row per target channel that has an enabled webhook. Returns the number of rows inserted.
 * A channel with a null release, or a project without an enabled webhook, enqueues nothing.
 */
export async function enqueueOutboxOnTransaction(tx: EnqueueTx, scope: OutboxScope): Promise<number> {
  const targets =
    scope.event === 'release.published'
      ? await tx.$queryRaw<EnqueueTarget[]>`
          SELECT \`Channel\`.\`id\`, \`Channel\`.\`projectId\`, \`Channel\`.\`name\` AS \`channelName\`,
            \`Channel\`.\`releaseId\`, \`Channel\`.\`revision\`
          FROM \`Channel\`
          INNER JOIN \`Project\` ON \`Project\`.\`id\` = \`Channel\`.\`projectId\`
          INNER JOIN \`ProjectWebhook\` ON \`ProjectWebhook\`.\`projectId\` = \`Channel\`.\`projectId\`
          WHERE \`Project\`.\`status\` = ${ACTIVE_STATUS}
            AND \`Channel\`.\`policy\` = ${LATEST_POLICY}
            AND \`Channel\`.\`releaseId\` = ${scope.releaseId}
            AND \`ProjectWebhook\`.\`enabled\` = true
          ORDER BY \`Channel\`.\`id\`
          FOR UPDATE`
      : await tx.$queryRaw<EnqueueTarget[]>`
          SELECT \`Channel\`.\`id\`, \`Channel\`.\`projectId\`, \`Channel\`.\`name\` AS \`channelName\`,
            \`Channel\`.\`releaseId\`, \`Channel\`.\`revision\`
          FROM \`Channel\`
          INNER JOIN \`ProjectWebhook\` ON \`ProjectWebhook\`.\`projectId\` = \`Channel\`.\`projectId\`
          WHERE \`Channel\`.\`projectId\` = ${scope.projectId}
            AND \`Channel\`.\`name\` = ${scope.channelName}
            AND \`Channel\`.\`releaseId\` IS NOT NULL
            AND \`ProjectWebhook\`.\`enabled\` = true
          ORDER BY \`Channel\`.\`id\`
          FOR UPDATE`;

  const event = scope.event;
  for (const target of targets) {
    await tx.$executeRaw`
      INSERT INTO \`Outbox\` (\`id\`, \`projectId\`, \`channelName\`, \`releaseId\`, \`channelRevision\`, \`event\`,
        \`status\`, \`attempts\`, \`nextAttemptAt\`, \`createdAt\`)
      VALUES (UUID(), ${target.projectId}, ${target.channelName}, ${target.releaseId}, ${target.revision},
        ${event}, 'pending', 0, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`;
  }
  return targets.length;
}
