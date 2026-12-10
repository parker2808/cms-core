import type { Prisma } from '../../generated/prisma/client.ts';

/**
 * Deletes a member and linked rows (sessions, accounts, user, project assignments).
 * Only callable via StudioTx.removeMemberRows (P2-R16 least privilege).
 */
export async function removeMemberRowsOnTransaction(
  tx: Prisma.TransactionClient,
  memberId: string,
): Promise<void> {
  const member = await tx.member.findUnique({
    where: { id: memberId },
    select: { userId: true },
  });
  if (!member) {
    throw new Error('member not found');
  }
  await tx.projectMember.deleteMany({ where: { memberId } });
  if (member.userId) {
    await tx.session.deleteMany({ where: { userId: member.userId } });
    await tx.account.deleteMany({ where: { userId: member.userId } });
    await tx.user.delete({ where: { id: member.userId } });
  }
  await tx.member.delete({ where: { id: memberId } });
}