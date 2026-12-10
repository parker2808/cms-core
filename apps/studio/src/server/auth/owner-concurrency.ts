export type OwnerConcurrencyTestHooks = {
  awaitRaceBarrier?: () => Promise<void>;
  /** Throws after owner-reset audit append; atomicity integration tests only. */
  ownerResetFailAfterAuditAppend?: () => void | Promise<void>;
  /** Throws after member-status audit append; atomicity integration tests only. */
  memberStatusFailAfterAuditAppend?: () => void | Promise<void>;
  usePlainRosterForTests?: boolean;
};