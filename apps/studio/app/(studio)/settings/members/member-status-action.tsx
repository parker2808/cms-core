'use client';

import { useRouter } from 'next/navigation';

import { MemberStatusControl } from '../../../../src/client/member-dialog.ts';
import { disableMember, enableMember } from './actions.ts';

/**
 * Row control for the members roster (S2g PR11). This client wrapper binds the two status actions and
 * supplies router.refresh after a confirmed change. Next's router stays here, so the tested client module
 * does not import next/*. Only strings cross from the server page; the login is shown as text.
 */
export function MemberStatusAction({
  memberId,
  login,
  status,
  isYou,
}: {
  memberId: string;
  login: string;
  status: string;
  isYou: boolean;
}) {
  const router = useRouter();
  return (
    <MemberStatusControl
      member={{ id: memberId, login, status, isYou }}
      disableAction={disableMember}
      enableAction={enableMember}
      onDone={() => router.refresh()}
    />
  );
}
