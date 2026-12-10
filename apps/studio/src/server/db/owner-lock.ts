import type { Prisma } from '../../generated/prisma/client.ts';
import type { LockedOwnerRow, OwnerLockReadOptions } from './studio-db-types.ts';

type OwnerLockTx = Pick<Prisma.TransactionClient, 'member' | '$queryRaw'>;

export async function lockOwnerRowsOnTransaction(
  tx: OwnerLockTx,
  options: OwnerLockReadOptions = {},
): Promise<LockedOwnerRow[]> {
  if (options.usePlainRosterForTests) {
    const roster = await tx.member.findMany({
      where: { role: 'owner' },
      select: { id: true, role: true, status: true, userId: true },
    });
    return roster.filter((row) => row.status === 'active');
  }
  return tx.$queryRaw<LockedOwnerRow[]>`
    SELECT id, role, status, userId
    FROM Member
    WHERE role = 'owner'
    ORDER BY id
    FOR UPDATE`;
}