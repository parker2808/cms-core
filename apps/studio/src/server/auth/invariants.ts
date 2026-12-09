/**
 * Pure member invariants (P2-R16). Enforcement in services uses these shapes in transactions.
 */

export type OwnerCountInput = {
  memberId: string;
  role: 'owner' | 'member';
  status: 'active' | 'disabled';
};

/** At least one active owner must remain after demoting or disabling an owner. */
export function wouldRemoveLastActiveOwner(
  members: OwnerCountInput[],
  targetMemberId: string,
): boolean {
  const activeOwners = members.filter(
    (member) => member.role === 'owner' && member.status === 'active',
  );
  const target = activeOwners.find((member) => member.memberId === targetMemberId);
  if (!target) {
    return false;
  }
  return activeOwners.length <= 1;
}

export function memberCannotChangeOwnRole(actorMemberId: string, targetMemberId: string): boolean {
  return actorMemberId === targetMemberId;
}

export function onlyOwnerMayChangeRoles(actorRole: 'owner' | 'member'): boolean {
  return actorRole === 'owner';
}