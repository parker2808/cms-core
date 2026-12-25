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
