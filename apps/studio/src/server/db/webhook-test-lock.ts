import type { Prisma } from '../../generated/prisma/client.ts';

// S6 P8 (design section 5, review P2 of dd184e5): the test-send limit reads the project's test-send audit rows with a
// locking read. On TiDB a plain read inside a transaction sees its start snapshot, so a second test send that waited on
// the project lock could miss the first send's row and pass the limit. The rows are selected FOR UPDATE on the
// transaction, which reads the latest committed version. The project lock (taken by the caller first) is what
// serialises the senders: a FOR UPDATE that matches no row locks nothing, so the limit relies on that lock, not on
// this read's locks. The caller takes no other write here.

type WebhookTestLockTx = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** The audit action of a test send. The service writes it; this helper only reads it. */
export const WEBHOOK_TEST_AUDIT_ACTION = 'delivery.webhook.test';

/**
 * Count (0 or 1) of the project's test-send audit rows at or after `since`, read FOR UPDATE. The window is strict
 * (`at > since`), the same rule the service states.
 */
export async function countRecentWebhookTestsOnTransaction(
  tx: WebhookTestLockTx,
  projectId: string,
  since: Date,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT \`id\`
    FROM \`AuditLog\`
    WHERE \`projectId\` = ${projectId} AND \`action\` = ${WEBHOOK_TEST_AUDIT_ACTION} AND \`at\` > ${since}
    LIMIT 1
    FOR UPDATE`;
  return rows.length;
}
