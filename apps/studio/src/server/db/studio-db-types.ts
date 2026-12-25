import type { PrismaClient } from '../../generated/prisma/client.ts';
import type { LockedDeliveryToken } from './delivery-token-lock.ts';
import type { DraftLockKey, LockedDraft } from './draft-lock.ts';
import type { MovedLatestChannel } from './move-latest-rows.ts';
import type { OutboxFinish, OutboxRow, OutboxSendDecision } from './outbox-claim.ts';
import type { ProjectLock } from './project-lock.ts';
import type { LockedPublishChannel, LockedPublishDraft, LockedPublishProject } from './publish-lock.ts';
import type { LockedRelease, LockedReleaseHead, LockedReleaseItem, ReleaseRecord } from './release-lock.ts';
import type { LockedProjectWebhook } from './webhook-lock.ts';

type ModelDelegate<K extends keyof PrismaClient> = PrismaClient[K];

type PickOps<
  K extends keyof PrismaClient,
  Ops extends keyof ModelDelegate<K> & string,
> = Pick<ModelDelegate<K>, Ops>;

export type StudioMember = PickOps<'member', 'findUnique' | 'create' | 'update' | 'updateMany'>;

export type StudioTxMember = PickOps<'member', 'findUnique' | 'findMany' | 'create' | 'update' | 'updateMany'>;

export type StudioUser = PickOps<'user', 'create' | 'findUnique' | 'update'>;

export type StudioAccount = PickOps<'account', 'create' | 'findFirst'>;

export type StudioSession = PickOps<
  'session',
  'create' | 'findUnique' | 'findMany' | 'update' | 'delete' | 'deleteMany'
>;

export type StudioAuditLog = PickOps<'auditLog', 'create' | 'findMany'>;

export type StudioAuditIp = PickOps<'auditIp', 'create'>;

export type StudioRateLimitBucket = PickOps<'rateLimitBucket', 'findUnique' | 'upsert'>;

/** Part 3 project, channel and history delegates: reads on StudioDb, writes on StudioTx only (S3 P1). */
export type StudioProject = PickOps<'project', 'findUnique' | 'findMany'>;

export type StudioTxProject = PickOps<'project', 'findUnique' | 'findMany' | 'create' | 'update'>;

export type StudioChannel = PickOps<'channel', 'findMany'>;

export type StudioTxChannel = PickOps<'channel', 'findMany' | 'create' | 'updateMany' | 'deleteMany'>;

export type StudioChannelMove = PickOps<'channelMove', 'findMany'>;

/** ChannelMove history (S5 P4): createMany is the publish batch; create stays for the manual move path. */
export type StudioTxChannelMove = PickOps<'channelMove', 'findMany' | 'create' | 'createMany'>;

/** S6 P8 webhook rows: a plain read on StudioDb (GET); on StudioTx only create and the CAS updateMany, after lockProjectWebhook. */
export type StudioProjectWebhook = PickOps<'projectWebhook', 'findUnique'>;

export type StudioTxProjectWebhook = PickOps<'projectWebhook', 'create' | 'updateMany'>;

/** Part 8 section 5 Draft (S4 P4): reads on StudioDb; create and revision-pinned updateMany on StudioTx only. */
export type StudioDraft = PickOps<'draft', 'findUnique' | 'findMany'>;

export type StudioTxDraft = PickOps<'draft', 'findUnique' | 'findMany' | 'create' | 'updateMany'>;

/** Delivery read tokens (S6 P5): the list reads on StudioDb; create and the pinned revoke updateMany on StudioTx only. */
export type StudioDeliveryToken = PickOps<'deliveryToken', 'findMany'>;

export type StudioTxDeliveryToken = PickOps<'deliveryToken', 'findMany' | 'create' | 'updateMany'>;

/** Outbox rows (S6 P9): one plain read for the owner's list, on StudioDb. Every write is raw, in db/outbox-claim.ts. */
export type StudioOutbox = PickOps<'outbox', 'findMany'>;

/** Publish rows (S5 P5): create and createMany only, on StudioTx. No update, delete or read delegate: reads are locking raw reads. */
export type StudioTxRelease = PickOps<'release', 'create'>;

export type StudioTxItemBlob = PickOps<'itemBlob', 'createMany'>;

export type StudioTxReleaseItem = PickOps<'releaseItem', 'createMany'>;

export type StudioTxReleaseProjectChecksum = PickOps<'releaseProjectChecksum', 'createMany'>;

export type LockedOwnerRow = {
  id: string;
  role: string;
  status: string;
  userId: string | null;
};

export type OwnerLockReadOptions = {
  /** Integration mutation checks only: plain roster without FOR UPDATE (must fail TiDB proofs). */
  usePlainRosterForTests?: boolean;
};

export type StudioTx = {
  member: StudioTxMember;
  user: StudioUser;
  account: StudioAccount;
  session: StudioSession;
  auditLog: StudioAuditLog;
  auditIp: StudioAuditIp;
  rateLimitBucket: StudioRateLimitBucket;
  project: StudioTxProject;
  channel: StudioTxChannel;
  channelMove: StudioTxChannelMove;
  draft: StudioTxDraft;
  projectWebhook: StudioTxProjectWebhook;
  deliveryToken: StudioTxDeliveryToken;
  lockOwnerRows: (options?: OwnerLockReadOptions) => Promise<LockedOwnerRow[]>;
  /**
   * ProjectWebhook row FOR UPDATE (S6 P8). Webhook writers call it after lockProject, so the project lock comes first
   * (the enqueue's order, S6 P7). Every rotation decision reads this row, never a plain read. Transaction-bound only.
   */
  lockProjectWebhook: (projectId: string) => Promise<LockedProjectWebhook | null>;
  /** Project row, then its channel rows, both FOR UPDATE (S3 P2b). Transaction-bound only: not on StudioDb. */
  lockProject: (key: string) => Promise<ProjectLock | null>;
  /** Draft row FOR UPDATE, a current read for the token save and import revision check (S4 P7, P11). Transaction-bound only. */
  lockDraft: (key: DraftLockKey) => Promise<LockedDraft | null>;
  /**
   * Points every active latest channel not on releaseId at it and stamps updatedById with actorId (S3 P16b;
   * S5 P4 raw predicate UPDATE). Transaction-bound only: not on StudioDb.
   */
  moveLatestChannels: (releaseId: string, actorId: string) => Promise<MovedLatestChannel[]>;
  /** Sole supported member delete path (P2-R16). */
  removeMemberRows: (memberId: string) => Promise<void>;
  /** Release rows for a publish (S5 P5). Transaction-bound only: not on StudioDb. */
  release: StudioTxRelease;
  itemBlob: StudioTxItemBlob;
  releaseItem: StudioTxReleaseItem;
  releaseProjectChecksum: StudioTxReleaseProjectChecksum;
  /** Creates the ReleaseHead row if missing, then locks it FOR UPDATE (S5 P5, design R1.2). */
  lockReleaseHead: () => Promise<LockedReleaseHead>;
  /** Plain snapshot reads for the review (S5 P9a): no lock, no insert. Inside one transaction they share its snapshot. */
  readReleaseHead: () => Promise<LockedReleaseHead>;
  readReleaseById: (id: string) => Promise<LockedRelease | null>;
  readReleaseItems: (releaseId: string, itemCount: number) => Promise<LockedReleaseItem[]>;
  /** Plain reads for the history API (S5 P10): one release row by id, and one page of rows newest first (20 + 1 probe). */
  readReleaseRecord: (id: string) => Promise<ReleaseRecord | null>;
  readReleasePage: (beforeSeq: number | null) => Promise<ReleaseRecord[]>;
  /** Raw UPDATE of the locked head to a new release; the affected-row count must be exactly 1. */
  advanceReleaseHead: (releaseId: string, seq: number) => Promise<void>;
  /** Current reads of one release by id, or by its idempotency key (FOR UPDATE). */
  lockReleaseById: (id: string) => Promise<LockedRelease | null>;
  lockReleaseByIdempotencyKey: (idempotencyKey: string) => Promise<LockedRelease | null>;
  /** Items of one release joined to their blobs; throws when the row count differs from itemCount. */
  lockReleaseItems: (releaseId: string, itemCount: number) => Promise<LockedReleaseItem[]>;
  /** Publish locks: all projects (archived included), the latest channels of active projects, all drafts. */
  lockAllProjects: () => Promise<LockedPublishProject[]>;
  lockLatestChannels: () => Promise<LockedPublishChannel[]>;
  lockAllDrafts: () => Promise<LockedPublishDraft[]>;
  /**
   * Outbox enqueue for one pointer change (S6 P7): the rows are inserted in this transaction, after the pointer
   * write, and only inserts happen. Returns the number of rows inserted. Transaction-bound only: not on StudioDb.
   */
  enqueueOutbox: (scope: OutboxScope) => Promise<number>;
  /** Count of the ChannelMove rows of one (projectKey, channelName), each locked FOR UPDATE (S6 P7 revision seed). */
  countChannelHistoryForUpdate: (projectKey: string, channelName: string) => Promise<number>;
  /** Count of the active (unrevoked) DeliveryToken rows of one project, each locked FOR UPDATE (S6 P5 cap of 10). */
  countActiveDeliveryTokensForUpdate: (projectId: string) => Promise<number>;
  /** Test-send audit rows of one project at or after `since`, read FOR UPDATE (S6 P8 review P2). Transaction-bound only. */
  countRecentWebhookTestsForUpdate: (projectId: string, since: Date) => Promise<number>;
  /** One DeliveryToken of one project, locked FOR UPDATE; null when the id is not in that project (S6 P5 revoke). */
  lockDeliveryToken: (projectId: string, tokenId: string) => Promise<LockedDeliveryToken | null>;
};

/**
 * What one pointer change enqueues (S6 design section 6). `release.published` names the new release (every
 * active latest channel on it); `channel.moved` names one channel of one project.
 */
export type OutboxScope =
  | { event: 'release.published'; releaseId: string }
  | { event: 'channel.moved'; projectId: string; channelName: string };

export type StudioDb = {
  member: StudioMember;
  user: StudioUser;
  account: StudioAccount;
  session: StudioSession;
  auditLog: StudioAuditLog;
  auditIp: StudioAuditIp;
  rateLimitBucket: StudioRateLimitBucket;
  project: StudioProject;
  channel: StudioChannel;
  channelMove: StudioChannelMove;
  draft: StudioDraft;
  projectWebhook: StudioProjectWebhook;
  deliveryToken: StudioDeliveryToken;
  outbox: StudioOutbox;
  $transaction: <R>(
    fn: (tx: StudioTx) => Promise<R>,
    options?: {
      maxWait?: number;
      timeout?: number;
    },
  ) => Promise<R>;
  $disconnect: () => Promise<void>;
};

export type AuditIpRetentionDb = {
  auditIp: {
    findExpired: (now: Date, take: number) => Promise<string[]>;
    deleteExpired: (ids: string[], now: Date) => Promise<number>;
  };
};

export type SessionMaintenanceDb = {
  session: {
    findExpired: (now: Date, take: number) => Promise<string[]>;
    deleteExpired: (ids: string[], now: Date) => Promise<number>;
  };
};

export type RateLimitMaintenanceDb = {
  rateLimitBucket: {
    findExpired: (now: Date, take: number) => Promise<string[]>;
    deleteExpired: (keys: string[], now: Date) => Promise<number>;
  };
};

/** One op, no caller-supplied keep count: the newest OPS_ERROR_KEEP_NEWEST rows stay (P10-R28). */
export type OpsErrorMaintenanceDb = {
  opsError: {
    trimToNewest: (take: number) => Promise<number>;
  };
};

/**
 * Create-only recorder for integrity rows (S5 P7, design R2.3). Handed out by getOpsErrorRecorderDb only to the
 * release integrity module, never on StudioDb: StudioDb has no opsError, which the type traps pin.
 */
export type OpsErrorRecorderDb = {
  opsError: {
    create: (row: { id: string; route: string; code: string; message: string }) => Promise<void>;
  };
};

export type RateLimitServiceDb = {
  rateLimitBucket: PickOps<'rateLimitBucket', 'findUnique' | 'upsert'>;
};

/** TiDB integration cleanup only (not for production callers). */
export type AuditIntegrationCleanupDb = {
  auditLog: PickOps<'auditLog', 'deleteMany'>;
  auditIp: PickOps<'auditIp', 'deleteMany'>;
};

/** GET /api/health probe: fixed read-only queries, no parameters. */
export type HealthProbeDb = {
  ping: () => Promise<void>;
  appliedMigrationNames: () => Promise<string[]>;
};

/** The health check builds the probe inside its shared promise, so db construction can throw there. */
export type HealthProbeFactory = () => HealthProbeDb | Promise<HealthProbeDb>;

/** S6 P6 delivery read handle: reads for GET /api/delivery/v1 and one conditional token touch. No write but the touch. */
export type DeliveryTokenRow = {
  id: string;
  projectId: string;
  hash: string;
  channelName: string | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
};
/** `imageHosts` is the stored Json column, unparsed: the delivery handler validates it again before it is served (P6b). */
export type DeliveryProjectRow = { id: string; key: string; imageHosts: unknown };
export type DeliveryChannelRow = { name: string; releaseId: string | null; revision: number };
export type DeliveryReleaseRow = { id: string; seq: number; checksum: string; minPackage: string; createdAt: Date };
export type DeliveryItemRow = { kind: string; scope: string; key: string; blobChecksum: string };
export type DeliveryBlobRow = { checksum: string; doc: unknown };
export type DeliveryReadDb = {
  findTokenByPrefix: (prefix: string) => Promise<DeliveryTokenRow | null>;
  /** One conditional UPDATE: only when lastUsedAt is null or before `staleBefore`. */
  touchToken: (id: string, staleBefore: Date, now: Date, lastPackage: string | null) => Promise<void>;
  findProjectById: (id: string) => Promise<DeliveryProjectRow | null>;
  findChannel: (projectId: string, name: string) => Promise<DeliveryChannelRow | null>;
  findProjectChecksum: (releaseId: string, projectKey: string) => Promise<string | null>;
  findRelease: (id: string) => Promise<DeliveryReleaseRow | null>;
  findItems: (releaseId: string, scopes: string[]) => Promise<DeliveryItemRow[]>;
  findBlobs: (checksums: string[]) => Promise<DeliveryBlobRow[]>;
};

/**
 * S6 P9 drain handle: the only way the drain reaches the Outbox. Each method is one statement or one short locking
 * transaction (readSendTarget); no method makes a network call. Outside the drain nothing receives this handle.
 */
export type OutboxDrainDb = {
  /** Plain read of due rows, at most `limit`. Ownership is decided by `claim`, never by this read. */
  findCandidates: (limit: number) => Promise<OutboxRow[]>;
  /** Fails rows whose lease expired after the last attempt. Returns the number of rows changed. */
  failExhaustedLeases: () => Promise<number>;
  /** Counted claim; the attempts count after the claim, or null when the row was not claimed. */
  claim: (id: string, claimToken: string) => Promise<number | null>;
  /** The locked decision for one claimed row (project, channel, webhook; no network inside). */
  readSendTarget: (row: OutboxRow) => Promise<OutboxSendDecision>;
  /** The guarded finish; false when the claim had already been lost. */
  finish: (id: string, claimToken: string, finish: OutboxFinish) => Promise<boolean>;
};

/** S6 P9 retention handle (housekeeping): `sent` and `stale` rows older than the retention cut-off, in batches. */
export type OutboxMaintenanceDb = {
  outbox: {
    findExpired: (now: Date, take: number) => Promise<string[]>;
    deleteExpired: (ids: string[], now: Date) => Promise<number>;
  };
};