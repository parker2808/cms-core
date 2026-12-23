import type { PrismaClient } from '../../generated/prisma/client.ts';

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
  lockOwnerRows: (options?: OwnerLockReadOptions) => Promise<LockedOwnerRow[]>;
  /** Sole supported member delete path (P2-R16). */
  removeMemberRows: (memberId: string) => Promise<void>;
};

export type StudioDb = {
  member: StudioMember;
  user: StudioUser;
  account: StudioAccount;
  session: StudioSession;
  auditLog: StudioAuditLog;
  auditIp: StudioAuditIp;
  rateLimitBucket: StudioRateLimitBucket;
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