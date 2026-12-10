export type OwnerConcurrencyTestHooks = {
  awaitRaceBarrier?: () => Promise<void>;
  /** Runs at the owner-reset barrier after sync, before the owner-role lock read (TiDB proofs). */
  ownerResetBarrierSideEffect?: () => void | Promise<void>;
  /** Runs after owner-role FOR UPDATE, before demotions (TiDB enable interleave proofs). */
  ownerResetAfterOwnerLock?: () => void | Promise<void>;
  /** Throws after owner-reset audit append; atomicity integration tests only. */
  ownerResetFailAfterAuditAppend?: () => void | Promise<void>;
  /** Throws after member-status audit append; atomicity integration tests only. */
  memberStatusFailAfterAuditAppend?: () => void | Promise<void>;
  /** Runs before owner-role FOR UPDATE in setMemberStatus (TiDB interleave proofs). */
  memberStatusBeforeOwnerLock?: () => void | Promise<void>;
  usePlainRosterForTests?: boolean;
};