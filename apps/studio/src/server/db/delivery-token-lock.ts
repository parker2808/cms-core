import type { Prisma } from '../../generated/prisma/client.ts';

// S6 P5 (design section 3, Revision 1 R1.2 item 4): the active-token count behind the cap of 10. The rows are
// selected FOR UPDATE and counted in code. A plain read inside the transaction would see its start snapshot, so
// two creators could both count 9. Runs under the project lock that createDeliveryToken already holds; no other
// write happens here.

type ActiveTokenLockTx = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** Count of the unrevoked DeliveryToken rows of one project, each locked FOR UPDATE. */
export async function countActiveDeliveryTokensOnTransaction(
  tx: ActiveTokenLockTx,
  projectId: string,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT \`id\`
    FROM \`DeliveryToken\`
    WHERE \`projectId\` = ${projectId} AND \`revokedAt\` IS NULL
    FOR UPDATE`;
  return rows.length;
}

export type LockedDeliveryToken = { id: string; revokedAt: Date | null };

// S6 P5 (R1.2 item 4, review of e972067): the revoke decision is taken from this row. A plain snapshot read of the
// token could predate a concurrent revoke that committed after this transaction began, so the row is read FOR UPDATE
// by id and project. Null means the token is not in this project (404). The caller decides from revokedAt.
/** The one token of one project, locked FOR UPDATE, or null when no row of that id belongs to the project. */
export async function lockDeliveryTokenOnTransaction(
  tx: ActiveTokenLockTx,
  projectId: string,
  tokenId: string,
): Promise<LockedDeliveryToken | null> {
  const rows = await tx.$queryRaw<LockedDeliveryToken[]>`
    SELECT \`id\`, \`revokedAt\`
    FROM \`DeliveryToken\`
    WHERE \`id\` = ${tokenId} AND \`projectId\` = ${projectId}
    FOR UPDATE`;
  const row = rows[0];
  return row ? { id: row.id, revokedAt: row.revokedAt } : null;
}
