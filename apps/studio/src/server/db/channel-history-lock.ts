import type { Prisma } from '../../generated/prisma/client.ts';

// S6 P7 (Revision 1 R1.2 item 7): the revision seed for a channel that is added again. Each history row of a
// (project key, channel name) pair is one revision step, so the count of its rows is the highest revision any
// earlier life of the channel reached (an add writes a `create` row, every later move one more). The rows are
// selected FOR UPDATE and counted in code, rather than trusting COUNT(*) to lock. Runs under the project lock
// that addChannel already holds; no other write happens here.

type HistoryLockTx = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** Count of the ChannelMove rows of one channel name in one project key, each locked FOR UPDATE. */
export async function countChannelHistoryOnTransaction(
  tx: HistoryLockTx,
  projectKey: string,
  channelName: string,
): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT \`id\`
    FROM \`ChannelMove\`
    WHERE \`projectKey\` = ${projectKey} AND \`channelName\` = ${channelName}
    FOR UPDATE`;
  return rows.length;
}
