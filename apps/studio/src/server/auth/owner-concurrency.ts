export type OwnerConcurrencyTestHooks = {
  awaitRaceBarrier?: () => Promise<void>;
  /** Throws after owner-reset mutations; atomicity integration tests only. */
  ownerResetFailAfterMutations?: () => void | Promise<void>;
  usePlainRosterForTests?: boolean;
};