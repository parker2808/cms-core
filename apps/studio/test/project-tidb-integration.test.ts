import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';

import { canonicalStringify, type TokenSetDoc } from '@parker2808/cms-core/release';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import { createDb } from '../src/server/db/index.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { mapThrownHandlerError } from '../src/server/http/api-response.ts';
import { addChannel } from '../src/server/projects/channel-crud.ts';
import { changePolicy, moveChannel } from '../src/server/projects/channel-pointer.ts';
import { createProject, type ServiceCtx } from '../src/server/projects/create-project.ts';
import { moveLatestForPublish } from '../src/server/projects/move-latest.ts';
import { type ReleasePort, releasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { archiveProject } from '../src/server/projects/update-project.ts';
import { saveTokens, type TokenSaveTarget } from '../src/server/tokens/save-tokens.ts';
import type { IntegrationPrismaClient } from './studio-integration-db-access.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const TIMEOUT_MS = 180_000;
const TX_OPTIONS = { maxWait: 5000, timeout: 30_000 };
const HOLD_MS = 500;

function uniqueKey(): string {
  return `p2b-lock-${randomBytes(6).toString('hex')}`;
}

test(
  'two transactions lock one project: the second waits, then sees the first new channel (P2b T1)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    const db = createDb({ url: tidbUrl });
    const prisma = integrationPrisma(db);
    const key = uniqueKey();
    let projectId: string | undefined;
    try {
      const project = await prisma.project.create({ data: { key, name: 'Lock wire', imageHosts: [] } });
      projectId = project.id;
      await prisma.channel.create({ data: { projectId, name: 'production', policy: 'pinned' } });

      let markFirstLocked!: () => void;
      const firstLocked = new Promise<void>((resolve) => {
        markFirstLocked = resolve;
      });
      let letFirstCommit!: () => void;
      const mayCommit = new Promise<void>((resolve) => {
        letFirstCommit = resolve;
      });

      const first = db.$transaction(async (tx) => {
        const locked = await tx.lockProject(key);
        markFirstLocked();
        assert.ok(locked, 'first transaction must lock the seeded project');
        await mayCommit;
        await tx.channel.create({ data: { projectId: locked.project.id, name: 'staging', policy: 'latest' } });
      }, TX_OPTIONS);

      await firstLocked;
      const second = db.$transaction(async (tx) => {
        const locked = await tx.lockProject(key);
        return {
          returnedAt: Date.now(),
          channels: locked ? locked.channels.map((channel) => channel.name).sort() : null,
        };
      }, TX_OPTIONS);

      await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
      const releasedAt = Date.now();
      letFirstCommit();
      await first;
      const seen = await second;

      assert.ok(
        seen.returnedAt >= releasedAt,
        'second lock returned before the first transaction was released: it did not wait',
      );
      assert.deepEqual(seen.channels, ['production', 'staging']);
    } finally {
      if (projectId) {
        await prisma.channel.deleteMany({ where: { projectId } }).catch(() => undefined);
        await prisma.project.deleteMany({ where: { id: projectId } }).catch(() => undefined);
      }
      await db.$disconnect();
    }
  },
);

type HeldRowLock = { locked: Promise<void>; release: () => void; done: Promise<void> };

// Holds a FOR UPDATE lock on one project row, in its own transaction, until release() is called.
function holdProjectRowLock(prisma: IntegrationPrismaClient, projectId: string): HeldRowLock {
  let markLocked!: () => void;
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  let release!: () => void;
  const mayFinish = new Promise<void>((resolve) => {
    release = resolve;
  });
  const done = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT \`id\` FROM \`Project\` WHERE \`id\` = ${projectId} FOR UPDATE`;
    markLocked();
    await mayFinish;
  }, TX_OPTIONS);
  return { locked, release, done };
}

// Real shape of a TiDB lock wait timeout (driver 1205) through Prisma 7.10.1 and the mariadb
// adapter: the code is P2010 for a raw query and P2039 for an ORM query. The driver code is in
// meta.driverAdapterError.cause.originalCode. The mapping must give 409 busy with no message.
async function assertLockWaitIsBusy(error: unknown, prismaCode: string): Promise<void> {
  assert.notEqual(error, undefined, 'the waiting transaction must fail while the row lock is held');
  const shape = error as {
    code?: unknown;
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  assert.equal(shape.code, prismaCode);
  assert.equal(shape.meta?.driverAdapterError?.cause?.originalCode, '1205');
  const response = mapThrownHandlerError(error);
  assert.equal(response.status, 409);
  assert.equal(await response.text(), '{"error":{"code":"CONFLICT","reason":"busy"}}');
}

test(
  'TiDB lock wait on a raw FOR UPDATE and on an ORM write maps to 409 busy (S3 P4)',
  { timeout: TIMEOUT_MS },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    const db = createDb({ url: tidbUrl });
    const prisma = integrationPrisma(db);
    const key = uniqueKey();
    let projectId: string | undefined;
    try {
      const project = await prisma.project.create({ data: { key, name: 'Busy map', imageHosts: [] } });
      projectId = project.id;

      const rawHolder = holdProjectRowLock(prisma, project.id);
      await Promise.race([rawHolder.locked, rawHolder.done]);
      const rawError = await prisma
        .$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SET SESSION innodb_lock_wait_timeout = 1');
          await tx.$queryRaw`SELECT \`id\` FROM \`Project\` WHERE \`id\` = ${project.id} FOR UPDATE`;
        }, TX_OPTIONS)
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      rawHolder.release();
      await rawHolder.done;
      await assertLockWaitIsBusy(rawError, 'P2010');

      const ormHolder = holdProjectRowLock(prisma, project.id);
      await Promise.race([ormHolder.locked, ormHolder.done]);
      const ormError = await prisma
        .$transaction(async (tx) => {
          await tx.$executeRawUnsafe('SET SESSION innodb_lock_wait_timeout = 1');
          await tx.project.update({ where: { id: project.id }, data: { note: 'busy map' } });
        }, TX_OPTIONS)
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      ormHolder.release();
      await ormHolder.done;
      await assertLockWaitIsBusy(ormError, 'P2039');
    } finally {
      if (projectId) {
        await prisma.project.deleteMany({ where: { id: projectId } }).catch(() => undefined);
      }
      await db.$disconnect();
    }
  },
);

// ---------------------------------------------------------------------------------------------
// S3 T2: the real services on the real wrapped db. Interleavings are forced with barriers:
// a hook pauses the first transaction after its lockProject call (lock held), the second
// transaction is started, and untilBlocked() waits for TiDB to report it in DATA_LOCK_WAITS
// (or to settle). No fixed sleeps decide the order.
// ---------------------------------------------------------------------------------------------

const T2_RELEASES = ['rel-a', 'rel-b', 'rel-c', 'rel-newest'];
const T2_POLL_MS = 20;
const T2_WAIT_LIMIT_MS = 30_000;

// T2 release port: lockNewest is the production head lock (S5 P6), so creates and adds take the head row
// as production does. exists is a test stub: every T2 release id exists, for the move rows.
const t2Releases: ReleasePort = {
  lockNewest: releasePort.lockNewest,
  exists: async (_tx: StudioTx, id: string) => T2_RELEASES.includes(id),
};

const t2Owner: AuthenticatedActor = { memberId: 'm-t2-owner', role: 'owner', projects: {} };

function t2Ctx(db: StudioDb): ServiceCtx {
  return { db, actor: t2Owner, requestId: 'req-t2', clientIp: null, releases: t2Releases };
}

type Gate = { open: () => void; wait: Promise<void> };

function gate(): Gate {
  const latch: { open?: () => void } = {};
  const wait = new Promise<void>((resolve) => {
    latch.open = resolve;
  });
  return { open: () => latch.open?.(), wait };
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

function settle<T>(work: Promise<T>): Promise<Outcome<T>> {
  return work.then(
    (value): Outcome<T> => ({ ok: true, value }),
    (error: unknown): Outcome<T> => ({ ok: false, error }),
  );
}

function assertRefusal(error: unknown, code: string, reason: string | null): void {
  assert.ok(error instanceof StudioHandlerError, `expected a StudioHandlerError, got ${String(error)}`);
  assert.equal(error.code, code);
  assert.equal(error.reason, reason);
}

// Wraps a value: named members are replaced, every other function is bound to the original.
function overlay<T extends object>(target: T, overrides: Record<string, unknown>): T {
  return new Proxy(target, {
    get(obj, prop) {
      if (typeof prop === 'string' && Object.hasOwn(overrides, prop)) return overrides[prop];
      const value: unknown = Reflect.get(obj, prop, obj);
      return typeof value === 'function' ? value.bind(obj) : value;
    },
  });
}

type TxHooks = {
  /** Runs inside the transaction after its lockProject call returned, so the row lock is held. */
  afterLock?: () => Promise<void>;
  /** Runs inside the transaction right after the key read in createProject returned its row (or null). */
  afterKeyRead?: () => Promise<void>;
  /** Every audit insert in the transaction throws, so the whole transaction must roll back. */
  failAudit?: boolean;
};

function hookTx(tx: StudioTx, hooks: TxHooks): StudioTx {
  const overrides: Record<string, unknown> = {};
  if (hooks.afterLock) {
    const afterLock = hooks.afterLock;
    const lockProject = tx.lockProject.bind(tx);
    overrides.lockProject = async (key: string) => {
      const locked = await lockProject(key);
      await afterLock();
      return locked;
    };
  }
  if (hooks.afterKeyRead) {
    const afterKeyRead = hooks.afterKeyRead;
    const project = tx.project;
    overrides.project = overlay(project, {
      findUnique: async (args: unknown) => {
        const row = await project.findUnique(args as never);
        await afterKeyRead();
        return row;
      },
    });
  }
  if (hooks.failAudit) {
    overrides.auditLog = {
      create: async () => {
        throw new Error('audit down');
      },
    };
  }
  return overlay(tx, overrides);
}

// The real wrapped db, with every transaction's callback receiving hooked tx members.
function withHooks(db: StudioDb, hooks: TxHooks): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options: unknown,
  ) => Promise<unknown>;
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options: unknown) =>
      transaction((tx) => fn(hookTx(tx, hooks)), options),
  });
}

// Resolves 'blocked' once TiDB reports at least `waiters` transactions waiting on a lock, or
// 'settled' if the other work finished first. Both are real outcomes; neither is a timed guess.
async function untilBlocked(
  prisma: IntegrationPrismaClient,
  other: Promise<unknown>,
  waiters = 1,
  limitMs = T2_WAIT_LIMIT_MS,
): Promise<'blocked' | 'settled'> {
  let settled = false;
  void other.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (settled) return 'settled';
    const rows = await prisma.$queryRaw<{ waiting: bigint | number }[]>`
      SELECT COUNT(*) AS waiting FROM information_schema.DATA_LOCK_WAITS`;
    if (Number(rows[0]?.waiting ?? 0) >= waiters) return 'blocked';
    await new Promise((resolve) => setTimeout(resolve, T2_POLL_MS));
  }
  throw new Error(`fewer than ${waiters} transaction(s) waited on a lock nor settled within ${limitMs} ms`);
}

type ChannelSeed = { name: string; policy: 'latest' | 'pinned'; releaseId: string | null };

async function seedProject(
  prisma: IntegrationPrismaClient,
  key: string,
  channels: ChannelSeed[],
  status: 'active' | 'archived' = 'active',
): Promise<string> {
  const project = await prisma.project.create({
    data: { key, name: 'T2 project', imageHosts: [], status, archivedAt: status === 'archived' ? new Date() : null },
  });
  for (const channel of channels) {
    await prisma.channel.create({
      data: { projectId: project.id, name: channel.name, policy: channel.policy, releaseId: channel.releaseId },
    });
  }
  return project.id;
}

async function channelState(prisma: IntegrationPrismaClient, projectId: string, name: string) {
  const channel = await prisma.channel.findFirst({
    where: { projectId, name },
    select: { releaseId: true, revision: true },
  });
  assert.ok(channel !== null, `channel ${name} must exist`);
  return channel;
}

async function dropTestProject(prisma: IntegrationPrismaClient, key: string): Promise<void> {
  const project = await prisma.project.findUnique({ where: { key }, select: { id: true } });
  await prisma.channelMove.deleteMany({ where: { projectKey: key } }).catch(() => undefined);
  await prisma.draft.deleteMany({ where: { kind: 'tokens', scope: key } }).catch(() => undefined);
  if (project) {
    await prisma.auditLog.deleteMany({ where: { projectId: project.id } }).catch(() => undefined);
    await prisma.channel.deleteMany({ where: { projectId: project.id } }).catch(() => undefined);
    await prisma.project.deleteMany({ where: { id: project.id } }).catch(() => undefined);
  }
}

type KeyedRun = { db: StudioDb; prisma: IntegrationPrismaClient; newKey: () => string };

// Runs one row against a fresh db handle; every key it creates is dropped afterwards.
function keyedRow(prefix: 't2' | 't3' | 't19', name: string, body: (run: KeyedRun) => Promise<void>): void {
  test(name, { timeout: TIMEOUT_MS }, async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    const db = createDb({ url: tidbUrl });
    const prisma = integrationPrisma(db);
    const keys: string[] = [];
    const newKey = () => {
      const key = `${prefix}-${randomBytes(6).toString('hex')}`;
      keys.push(key);
      return key;
    };
    try {
      await body({ db, prisma, newKey });
    } finally {
      for (const key of keys) {
        await dropTestProject(prisma, key);
      }
      await db.$disconnect();
    }
  });
}

const t2Row = (name: string, body: (run: KeyedRun) => Promise<void>): void => keyedRow('t2', name, body);

t2Row('T2 parallel same-revision moves: the lock holder wins, the other gets 409 stale', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const projectId = await seedProject(prisma, key, [{ name: 'production', policy: 'latest', releaseId: 'rel-a' }]);

  const held = gate();
  const release = gate();
  const holder = withHooks(db, {
    afterLock: async () => {
      held.open();
      await release.wait;
    },
  });
  const first = settle(
    moveChannel(t2Ctx(holder), key, 'production', { toReleaseId: 'rel-b', reason: 'manual', expectedRevision: 1 }),
  );
  await held.wait;
  const second = settle(
    moveChannel(t2Ctx(db), key, 'production', { toReleaseId: 'rel-c', reason: 'manual', expectedRevision: 1 }),
  );
  assert.equal(await untilBlocked(prisma, second), 'blocked', 'the second move must wait on the project row lock');
  release.open();

  const a = await first;
  const b = await second;
  assert.equal(a.ok, true, 'the lock holder must succeed');
  if (b.ok) assert.fail('the second move at the same revision must not succeed');
  assertRefusal(b.error, 'CONFLICT', 'stale');
  assert.deepEqual(await channelState(prisma, projectId, 'production'), { releaseId: 'rel-b', revision: 2 });
  assert.equal(await prisma.channelMove.count({ where: { projectKey: key } }), 1);
});

t2Row('T2 parallel adds at four channels: one add wins, the other is 409 limit_reached, five channels', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const projectId = await seedProject(
    prisma,
    key,
    ['production', 'staging', 'qa', 'dev'].map((name) => ({ name, policy: 'latest' as const, releaseId: 'rel-a' })),
  );

  const held = gate();
  const release = gate();
  const holder = withHooks(db, {
    afterLock: async () => {
      held.open();
      await release.wait;
    },
  });
  const first = settle(addChannel(t2Ctx(holder), key, { name: 'lane-one', policy: 'latest' }));
  await held.wait;
  const second = settle(addChannel(t2Ctx(db), key, { name: 'lane-two', policy: 'latest' }));
  // The lock holder holds the release head and the project (S5 P6 order), so the second add waits on the head first.
  assert.equal(await untilBlocked(prisma, second), 'blocked', 'the second add must wait on the release head row');
  release.open();

  const a = await first;
  const b = await second;
  assert.equal(a.ok, true, 'the lock holder must add its channel');
  if (b.ok) assert.fail('the second add at four channels must not succeed');
  assertRefusal(b.error, 'CONFLICT', 'limit_reached');
  assert.equal(await prisma.channel.count({ where: { projectId } }), 5);
});

t2Row('T2 archive holds the lock: a move queued behind it is 409 project_archived and writes nothing', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const projectId = await seedProject(prisma, key, [{ name: 'production', policy: 'latest', releaseId: 'rel-a' }]);

  const held = gate();
  const release = gate();
  const archiver = withHooks(db, {
    afterLock: async () => {
      held.open();
      await release.wait;
    },
  });
  const archive = settle(archiveProject(t2Ctx(archiver), key, key));
  await held.wait;
  const move = settle(
    moveChannel(t2Ctx(db), key, 'production', { toReleaseId: 'rel-b', reason: 'manual', expectedRevision: 1 }),
  );
  assert.equal(await untilBlocked(prisma, move), 'blocked', 'the move must wait on the project row lock');
  release.open();

  const a = await archive;
  const b = await move;
  assert.equal(a.ok, true, 'the archive must succeed');
  if (b.ok) assert.fail('no move may land after the archive');
  assertRefusal(b.error, 'CONFLICT', 'project_archived');
  assert.equal((await prisma.project.findUnique({ where: { key }, select: { status: true } }))?.status, 'archived');
  assert.deepEqual(await channelState(prisma, projectId, 'production'), { releaseId: 'rel-a', revision: 1 });
  assert.equal(await prisma.channelMove.count({ where: { projectKey: key } }), 0);
});

t2Row('T2 move holds the lock: the move lands before the archive and both succeed', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const projectId = await seedProject(prisma, key, [{ name: 'production', policy: 'latest', releaseId: 'rel-a' }]);

  const held = gate();
  const release = gate();
  const mover = withHooks(db, {
    afterLock: async () => {
      held.open();
      await release.wait;
    },
  });
  const move = settle(
    moveChannel(t2Ctx(mover), key, 'production', { toReleaseId: 'rel-b', reason: 'manual', expectedRevision: 1 }),
  );
  await held.wait;
  const archive = settle(archiveProject(t2Ctx(db), key, key));
  assert.equal(await untilBlocked(prisma, archive), 'blocked', 'the archive must wait on the project row lock');
  release.open();

  assert.equal((await move).ok, true, 'the move that holds the lock must succeed');
  assert.equal((await archive).ok, true, 'the archive that waited must then succeed');
  assert.equal((await prisma.project.findUnique({ where: { key }, select: { status: true } }))?.status, 'archived');
  assert.deepEqual(await channelState(prisma, projectId, 'production'), { releaseId: 'rel-b', revision: 2 });
  assert.equal(await prisma.channelMove.count({ where: { projectKey: key } }), 1);
});

// S5 P6: the release head is the first lock of a create, so two creates of one key are serialised by the head.
// The second create waits before its key read; it cannot read "no key" while the first one is still open.
t2Row('T2 duplicate-key create race: the second create waits on the release head, one project is created, the other is 409 key_taken', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const held = gate();
  const release = gate();
  const first = withHooks(db, {
    afterKeyRead: async () => {
      held.open();
      await release.wait;
    },
  });
  const a = settle(createProject(t2Ctx(first), { key, name: 'Race A' }));
  await held.wait;
  const b = settle(createProject(t2Ctx(db), { key, name: 'Race B' }));
  assert.equal(await untilBlocked(prisma, b), 'blocked', 'the second create must wait on the release head row');
  release.open();
  const [ra, rb] = [await a, await b];

  const winners = [ra, rb].filter((outcome) => outcome.ok);
  assert.equal(winners.length, 1, 'exactly one create must win');
  const loser = ra.ok ? rb : ra;
  if (loser.ok) assert.fail('the loser must be refused');
  assertRefusal(loser.error, 'CONFLICT', 'key_taken');
  const project = await prisma.project.findUnique({ where: { key }, select: { id: true } });
  assert.ok(project !== null, 'the winning project must exist');
  assert.equal(await prisma.channel.count({ where: { projectId: project.id } }), 1);
});

// S5 P6 head-first rows (design R6c and R7). An outside transaction holds the release head row, as a publish
// does, and writes a marker into it before it waits. The head is shared by every row of this file, so each
// head-holding row resets it to NULL in finally. Neither row needs a Release row: addChannel and changePolicy
// copy the head's releaseId and never call exists (only move does).
const HEAD_MARKER = 'rel-head-marker';

// Holds the release head row in its own transaction and writes `marker` into it before reporting locked.
// The marker is committed when the holder finishes, so a service that reads the head after its wait sees it.
function holdReleaseHead(prisma: IntegrationPrismaClient, marker: string): HeldRowLock {
  let markLocked!: () => void;
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  let release!: () => void;
  const mayFinish = new Promise<void>((resolve) => {
    release = resolve;
  });
  const done = prisma.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT INTO \`ReleaseHead\` (\`id\`, \`seq\`) VALUES ('head', 0) ON DUPLICATE KEY UPDATE \`id\` = \`id\``;
    await tx.$queryRaw`SELECT \`id\` FROM \`ReleaseHead\` WHERE \`id\` = 'head' FOR UPDATE`;
    await tx.$executeRaw`UPDATE \`ReleaseHead\` SET \`releaseId\` = ${marker}, \`seq\` = 1 WHERE \`id\` = 'head'`;
    markLocked();
    await mayFinish;
  }, TX_OPTIONS);
  return { locked, release, done };
}

// The head row must be committed before another connection can lock it with NOWAIT (an uncommitted insert is invisible).
async function ensureReleaseHeadRow(prisma: IntegrationPrismaClient): Promise<void> {
  await prisma.$executeRaw`INSERT INTO \`ReleaseHead\` (\`id\`, \`seq\`) VALUES ('head', 0) ON DUPLICATE KEY UPDATE \`id\` = \`id\``;
}

async function resetReleaseHead(prisma: IntegrationPrismaClient): Promise<void> {
  await prisma.$executeRaw`UPDATE \`ReleaseHead\` SET \`releaseId\` = NULL, \`seq\` = 0 WHERE \`id\` = 'head'`;
}

// Takes the project row lock with NOWAIT on its own connection. It errors while any transaction holds the row.
async function assertProjectLockIsFree(prisma: IntegrationPrismaClient, projectId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT \`id\` FROM \`Project\` WHERE \`id\` = ${projectId} FOR UPDATE NOWAIT`;
  }, TX_OPTIONS);
}

// The release head is held by another transaction: a NOWAIT lock on it must fail. The check accepts TiDB's
// NOWAIT error (driver code 3572, or the NOWAIT text). Not run locally: CI is the first run of this check.
async function assertReleaseHeadIsHeld(prisma: IntegrationPrismaClient): Promise<void> {
  await assert.rejects(
    prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT \`id\` FROM \`ReleaseHead\` WHERE \`id\` = 'head' FOR UPDATE NOWAIT`;
    }, TX_OPTIONS),
    (error: unknown) => {
      const shape = error as { meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } } };
      return shape.meta?.driverAdapterError?.cause?.originalCode === '3572' || /NOWAIT/i.test(String(error));
    },
  );
}

t2Row('T2 S5 P6 add channel still waits on the project row lock: a project holder blocks it after the head is taken', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const projectId = await seedProject(prisma, key, [{ name: 'production', policy: 'latest', releaseId: 'rel-a' }]);
  await ensureReleaseHeadRow(prisma);
  const holder = holdProjectRowLock(prisma, projectId);
  try {
    await holder.locked;
    const add = settle(addChannel(t2Ctx(db), key, { name: 'lane-one', policy: 'latest' }));
    try {
      assert.equal(await untilBlocked(prisma, add), 'blocked', 'the add must wait on the project row lock');
      // Head first, then the project: the waiting add already holds the release head.
      await assertReleaseHeadIsHeld(prisma);
    } finally {
      holder.release();
    }
    await holder.done;
    assert.equal((await add).ok, true, 'the add must succeed once the project lock is released');
    assert.equal(await prisma.channel.count({ where: { projectId } }), 2);
  } finally {
    holder.release();
    await holder.done.catch(() => undefined);
  }
});

t2Row('T2 S5 P6 add channel waits on the release head before it takes the project lock (R6c)', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const projectId = await seedProject(prisma, key, [{ name: 'production', policy: 'latest', releaseId: 'rel-a' }]);
  const head = holdReleaseHead(prisma, HEAD_MARKER);
  try {
    await head.locked;
    const add = settle(addChannel(t2Ctx(db), key, { name: 'lane-one', policy: 'latest' }));
    try {
      assert.equal(await untilBlocked(prisma, add), 'blocked', 'the add must wait on the release head row');
      await assertProjectLockIsFree(prisma, projectId);
    } finally {
      head.release();
    }
    await head.done;
    assert.equal((await add).ok, true, 'the add must succeed once the head is released');
    // Read after the wait: the new channel carries the marker the holder committed (planProjectCreate copies the head).
    assert.deepEqual(await channelState(prisma, projectId, 'lane-one'), { releaseId: HEAD_MARKER, revision: 1 });
    assert.deepEqual(
      await prisma.channelMove.findMany({
        where: { projectKey: key, channelName: 'lane-one' },
        select: { fromRelease: true, toRelease: true, reason: true },
      }),
      [{ fromRelease: null, toRelease: HEAD_MARKER, reason: 'create' }],
    );
  } finally {
    head.release();
    await head.done.catch(() => undefined);
    await resetReleaseHead(prisma);
  }
});

t2Row('T2 S5 P6 change policy to latest waits on the release head before it takes the project lock (R7)', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const projectId = await seedProject(prisma, key, [
    { name: 'production', policy: 'latest', releaseId: 'rel-a' },
    { name: 'staging', policy: 'pinned', releaseId: 'rel-a' },
  ]);
  const head = holdReleaseHead(prisma, HEAD_MARKER);
  try {
    await head.locked;
    const change = settle(changePolicy(t2Ctx(db), key, 'staging', { policy: 'latest', expectedRevision: 1 }));
    try {
      assert.equal(await untilBlocked(prisma, change), 'blocked', 'the policy change must wait on the release head row');
      await assertProjectLockIsFree(prisma, projectId);
    } finally {
      head.release();
    }
    await head.done;
    assert.equal((await change).ok, true, 'the policy change must succeed once the head is released');
    // planPolicyChange: pinned to latest moves to the newest release, which is the marker read after the wait (revision 1 -> 2).
    assert.deepEqual(await channelState(prisma, projectId, 'staging'), { releaseId: HEAD_MARKER, revision: 2 });
    assert.deepEqual(
      await prisma.channelMove.findMany({
        where: { projectKey: key, channelName: 'staging', reason: 'policy' },
        select: { fromRelease: true, toRelease: true },
      }),
      [{ fromRelease: 'rel-a', toRelease: HEAD_MARKER }],
    );
  } finally {
    head.release();
    await head.done.catch(() => undefined);
    await resetReleaseHead(prisma);
  }
});

t2Row('T2 audit failure leaves no row: a failed create writes no project, channel or history; a failed add writes no channel', async ({ db, prisma, newKey }) => {
  const createKey = newKey();
  await assert.rejects(
    createProject(t2Ctx(withHooks(db, { failAudit: true })), { key: createKey, name: 'No audit' }),
    /audit down/,
  );
  assert.equal(await prisma.project.count({ where: { key: createKey } }), 0);
  assert.equal(await prisma.channel.count({ where: { project: { key: createKey } } }), 0, 'a failed create writes no channel');
  assert.equal(await prisma.channelMove.count({ where: { projectKey: createKey } }), 0);

  const key = newKey();
  const projectId = await seedProject(prisma, key, [{ name: 'production', policy: 'latest', releaseId: 'rel-a' }]);
  await assert.rejects(
    addChannel(t2Ctx(withHooks(db, { failAudit: true })), key, { name: 'lane-one', policy: 'latest' }),
    /audit down/,
  );
  assert.equal(await prisma.channel.count({ where: { projectId } }), 1);
});

// ---------------------------------------------------------------------------------------------
// S3 T3: move-latest on TiDB. moveLatestForPublish runs inside a real transaction (the S5 shape)
// and manual moves are the real moveChannel. Interleavings use the T2 barriers. Waits on
// information_schema.DATA_LOCK_WAITS are capped at T3_WAIT_LIMIT_MS, below the 10 s transaction
// timeout the production transactions use, so a queued transaction cannot time out while we wait.
// ---------------------------------------------------------------------------------------------

const T3_TX_OPTIONS = { maxWait: 5000, timeout: 10_000 };
const T3_WAIT_LIMIT_MS = 5_000;
const T3_PUBLISHER = 'm-t3-publisher';
const T3_CONCURRENT_RUNS = 20;

function publishLatest(db: StudioDb, releaseId: string, auditId: string): Promise<number> {
  return db.$transaction(
    (tx) => moveLatestForPublish(tx, { releaseId, actorId: T3_PUBLISHER, auditId, at: new Date() }),
    T3_TX_OPTIONS,
  );
}

function auditIdFor(label: string): string {
  return `t3-audit-${label}-${randomBytes(6).toString('hex')}`;
}

// Reports the Prisma code, the driver code and the message as they are, so a deadlock or a lock
// wait shows up in the failure text. Nothing here retries.
function describeFailure(error: unknown): string {
  const shape = error as {
    code?: unknown;
    message?: unknown;
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  const driverCode = String(shape.meta?.driverAdapterError?.cause?.originalCode);
  return `prisma code ${String(shape.code)}, driver code ${driverCode}, message: ${String(shape.message ?? error)}`;
}

function publishedCount(outcome: Outcome<number>, label: string): number {
  if (!outcome.ok) assert.fail(`${label} failed: ${describeFailure(outcome.error)}`);
  return outcome.value;
}

// Holds a FOR UPDATE lock on one channel row, in its own transaction, until release() is called.
function holdChannelRowLock(prisma: IntegrationPrismaClient, channelId: string): HeldRowLock {
  let markLocked!: () => void;
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  let release!: () => void;
  const mayFinish = new Promise<void>((resolve) => {
    release = resolve;
  });
  const done = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT \`id\` FROM \`Channel\` WHERE \`id\` = ${channelId} FOR UPDATE`;
    markLocked();
    await mayFinish;
  }, TX_OPTIONS);
  return { locked, release, done };
}

async function channelIdOf(prisma: IntegrationPrismaClient, projectId: string, name: string): Promise<string> {
  const channel = await prisma.channel.findFirst({ where: { projectId, name }, select: { id: true } });
  assert.ok(channel !== null, `channel ${name} must exist`);
  return channel.id;
}

function sortByChannel<T extends { channelName: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.channelName.localeCompare(b.channelName));
}

const t3Row = (name: string, body: (run: KeyedRun) => Promise<void>): void => keyedRow('t3', name, body);

t3Row('T3 publish moves only active latest channels behind the target: pinned, archived and already-current are untouched, one history row per moved channel', async ({ db, prisma, newKey }) => {
  const active = newKey();
  const archived = newKey();
  const activeId = await seedProject(prisma, active, [
    { name: 'production', policy: 'latest', releaseId: 'rel-a' },
    { name: 'staging', policy: 'latest', releaseId: null },
    { name: 'qa', policy: 'latest', releaseId: 'rel-new' },
    { name: 'pinned', policy: 'pinned', releaseId: 'rel-a' },
  ]);
  const archivedId = await seedProject(prisma, archived, [{ name: 'production', policy: 'latest', releaseId: 'rel-a' }], 'archived');
  const auditId = auditIdFor('t3a');

  const moved = await publishLatest(db, 'rel-new', auditId);

  assert.deepEqual(await channelState(prisma, activeId, 'production'), { releaseId: 'rel-new', revision: 2 });
  assert.deepEqual(await channelState(prisma, activeId, 'staging'), { releaseId: 'rel-new', revision: 2 });
  assert.deepEqual(await channelState(prisma, activeId, 'qa'), { releaseId: 'rel-new', revision: 1 }, 'already current: untouched');
  assert.deepEqual(await channelState(prisma, activeId, 'pinned'), { releaseId: 'rel-a', revision: 1 }, 'pinned: untouched');
  assert.deepEqual(await channelState(prisma, archivedId, 'production'), { releaseId: 'rel-a', revision: 1 }, 'archived project: untouched');

  const history = await prisma.channelMove.findMany({
    where: { projectKey: { in: [active, archived] } },
    select: { projectKey: true, channelName: true, fromRelease: true, toRelease: true, reason: true, actorId: true, auditId: true },
  });
  assert.deepEqual(sortByChannel(history), [
    { projectKey: active, channelName: 'production', fromRelease: 'rel-a', toRelease: 'rel-new', reason: 'publish', actorId: T3_PUBLISHER, auditId },
    { projectKey: active, channelName: 'staging', fromRelease: null, toRelease: 'rel-new', reason: 'publish', actorId: T3_PUBLISHER, auditId },
  ]);
  // The helper's count matches the history written for this publish, across the whole database.
  assert.equal(moved, await prisma.channelMove.count({ where: { auditId } }), 'one history row per moved channel');
});

t3Row('T3 publish holds the project lock: a manual move queued behind it is 409 stale, and the publish is not lost', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const projectId = await seedProject(prisma, key, [{ name: 'production', policy: 'latest', releaseId: 'rel-a' }]);

  // A raw holder keeps the production channel row locked. The publish takes the project row first,
  // then waits on that channel row; the manual move then waits on the project row the publish holds.
  const holder = holdChannelRowLock(prisma, await channelIdOf(prisma, projectId, 'production'));
  await Promise.race([holder.locked, holder.done]);
  const publish = settle(publishLatest(db, 'rel-b', auditIdFor('t3b-publish-first')));
  assert.equal(
    await untilBlocked(prisma, publish, 1, T3_WAIT_LIMIT_MS),
    'blocked',
    'the publish must wait on the channel row lock',
  );
  const manual = settle(
    moveChannel(t2Ctx(db), key, 'production', { toReleaseId: 'rel-c', reason: 'manual', expectedRevision: 1 }),
  );
  assert.equal(
    await untilBlocked(prisma, manual, 2, T3_WAIT_LIMIT_MS),
    'blocked',
    'the manual move must queue behind the publish on the project row',
  );
  holder.release();
  await holder.done;

  publishedCount(await publish, 'the publish');
  const outcome = await manual;
  if (outcome.ok) assert.fail('the manual move at the old revision must not succeed after the publish');
  assertRefusal(outcome.error, 'CONFLICT', 'stale');
  assert.deepEqual(await channelState(prisma, projectId, 'production'), { releaseId: 'rel-b', revision: 2 });
  const history = await prisma.channelMove.findMany({
    where: { projectKey: key },
    select: { reason: true, fromRelease: true, toRelease: true },
  });
  assert.deepEqual(history, [{ reason: 'publish', fromRelease: 'rel-a', toRelease: 'rel-b' }]);
});

t3Row('T3 manual move holds the project lock: the publish queued behind it moves the new release, no update is lost', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const projectId = await seedProject(prisma, key, [{ name: 'production', policy: 'latest', releaseId: 'rel-a' }]);

  const held = gate();
  const release = gate();
  const mover = withHooks(db, {
    afterLock: async () => {
      held.open();
      await release.wait;
    },
  });
  const manual = settle(
    moveChannel(t2Ctx(mover), key, 'production', { toReleaseId: 'rel-c', reason: 'manual', expectedRevision: 1 }),
  );
  await held.wait;
  const publish = settle(publishLatest(db, 'rel-b', auditIdFor('t3b-manual-first')));
  assert.equal(
    await untilBlocked(prisma, publish, 1, T3_WAIT_LIMIT_MS),
    'blocked',
    'the publish must wait on the project row lock',
  );
  release.open();

  assert.equal((await manual).ok, true, 'the manual move that holds the lock must succeed');
  publishedCount(await publish, 'the publish that waited');
  // The publish ran after the manual move, so it moved from rel-c and the revision counts both moves.
  assert.deepEqual(await channelState(prisma, projectId, 'production'), { releaseId: 'rel-b', revision: 3 });
  const history = await prisma.channelMove.findMany({
    where: { projectKey: key },
    select: { reason: true, fromRelease: true, toRelease: true },
  });
  assert.deepEqual(
    [...history].sort((a, b) => a.reason.localeCompare(b.reason)),
    [
      { reason: 'manual', fromRelease: 'rel-a', toRelease: 'rel-c' },
      { reason: 'publish', fromRelease: 'rel-c', toRelease: 'rel-b' },
    ],
  );
});

t3Row(`T3 two publishes at once, ${T3_CONCURRENT_RUNS} runs: no deadlock, both succeed, each publish moves both latest channels`, async ({ db, prisma, newKey }) => {
  for (let run = 1; run <= T3_CONCURRENT_RUNS; run += 1) {
    const key = newKey();
    const projectId = await seedProject(prisma, key, [
      { name: 'production', policy: 'latest', releaseId: 'rel-a' },
      { name: 'staging', policy: 'latest', releaseId: null },
      { name: 'pinned', policy: 'pinned', releaseId: 'rel-a' },
    ]);
    const releaseX = `rel-x${run}`;
    const releaseY = `rel-y${run}`;
    // Both transactions start in the same tick; nothing retries a failure.
    const first = settle(publishLatest(db, releaseX, auditIdFor(`t3c-x${run}`)));
    const second = settle(publishLatest(db, releaseY, auditIdFor(`t3c-y${run}`)));
    const movedX = publishedCount(await first, `run ${run}, publish X`);
    const movedY = publishedCount(await second, `run ${run}, publish Y`);
    assert.ok(movedX >= 2 && movedY >= 2, `run ${run}: each publish must move this project's two latest channels`);

    for (const name of ['production', 'staging']) {
      const state = await channelState(prisma, projectId, name);
      assert.equal(state.revision, 3, `run ${run}: ${name} takes one move from each publish`);
      assert.ok([releaseX, releaseY].includes(state.releaseId ?? ''), `run ${run}: ${name} ends on one of the two releases`);
    }
    assert.deepEqual(await channelState(prisma, projectId, 'pinned'), { releaseId: 'rel-a', revision: 1 });
    const publishes = await prisma.channelMove.findMany({
      where: { projectKey: key, reason: 'publish' },
      select: { channelName: true },
    });
    assert.equal(publishes.filter((row) => row.channelName === 'production').length, 2, `run ${run}`);
    assert.equal(publishes.filter((row) => row.channelName === 'staging').length, 2, `run ${run}`);
    await dropTestProject(prisma, key);
  }
});

// S5 P4 (design R1.1): the publish transaction has begun and read once, then another connection commits a new
// latest channel on the active project, then the publish runs. The locking read sees that channel; the
// UPDATE must move it too, so its pointer, revision and history agree. Prisma's updateMany selected ids from
// the snapshot and missed it: the history said moved, the pointer did not.
t3Row('T3 publish after another connection commits a latest channel: the late channel moves too, and its pointer, revision and history agree', async ({ db, prisma, newKey }) => {
  const key = newKey();
  const projectId = await seedProject(prisma, key, [{ name: 'production', policy: 'latest', releaseId: 'rel-a' }]);
  const auditId = auditIdFor('t3d');
  const begun = gate();
  const committed = gate();
  const publish = settle(
    db.$transaction(async (tx) => {
      // A plain read pins this transaction's snapshot before the other connection commits.
      await tx.channel.findMany({ where: { projectId }, select: { id: true } });
      begun.open();
      await committed.wait;
      return moveLatestForPublish(tx, { releaseId: 'rel-d', actorId: T3_PUBLISHER, auditId, at: new Date() });
    }, T3_TX_OPTIONS),
  );
  try {
    await Promise.race([begun.wait, publish]);
    await prisma.channel.create({ data: { projectId, name: 'late', policy: 'latest' } });
  } finally {
    committed.open();
  }

  assert.equal(publishedCount(await publish, 'the publish'), 2, 'the publish moves the snapshot channel and the late one');
  assert.deepEqual(await channelState(prisma, projectId, 'production'), { releaseId: 'rel-d', revision: 2 });
  assert.deepEqual(await channelState(prisma, projectId, 'late'), { releaseId: 'rel-d', revision: 2 }, 'the late channel pointer moved');
  const history = await prisma.channelMove.findMany({
    where: { auditId },
    select: { projectKey: true, channelName: true, fromRelease: true, toRelease: true, reason: true, actorId: true },
  });
  assert.deepEqual(sortByChannel(history), [
    { projectKey: key, channelName: 'late', fromRelease: null, toRelease: 'rel-d', reason: 'publish', actorId: T3_PUBLISHER },
    { projectKey: key, channelName: 'production', fromRelease: 'rel-a', toRelease: 'rel-d', reason: 'publish', actorId: T3_PUBLISHER },
  ]);
});

// ---------------------------------------------------------------------------------------------
// S4 P19: token save races on TiDB (S4 P7, saveTokens). Interleavings use the gates and hooks above.
// The draft row is read with a locking read (lockDraft, FOR UPDATE), which on TiDB sees the latest
// committed revision, so a save that began before another commit is refused as stale. Prisma's
// updateMany runs as a snapshot SELECT on {id, revision} and then an UPDATE by id, so the update
// filter is not a guard on its own: the held row lock is. Every row asserts the correct outcome.
// ---------------------------------------------------------------------------------------------

const P19_OLD_DOC: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#101010' } } };
const P19_NEW_DOC: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#202020' } } };
const P19_OTHER_DOC: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#303030' } } };
const P19_OWNER: AuthenticatedActor = { memberId: 'm-p19-owner', role: 'owner', projects: {} };
const P19_SHARED: TokenSaveTarget = { scope: 'shared' };

function p19Ctx(db: StudioDb): ServiceCtx {
  return { db, actor: P19_OWNER, requestId: 'req-p19', clientIp: null, releases: t2Releases };
}

function p19Project(key: string): TokenSaveTarget {
  return { scope: 'project', key };
}

async function seedDraft(prisma: IntegrationPrismaClient, scope: string, doc: TokenSetDoc, revision: number): Promise<void> {
  await prisma.draft.create({
    data: {
      kind: 'tokens',
      scope,
      key: 'default',
      doc: doc as never,
      checksum: 'p19-seed',
      revision,
      updatedById: P19_OWNER.memberId,
    },
  });
}

async function draftState(prisma: IntegrationPrismaClient, scope: string): Promise<{ revision: number; doc: string } | null> {
  const row = await prisma.draft.findUnique({
    where: { kind_scope_key: { kind: 'tokens', scope, key: 'default' } },
    select: { revision: true, doc: true },
  });
  return row === null ? null : { revision: row.revision, doc: canonicalStringify(row.doc as unknown as TokenSetDoc) };
}

async function clearSharedDraft(prisma: IntegrationPrismaClient): Promise<void> {
  await prisma.draft.deleteMany({ where: { kind: 'tokens', scope: 'shared' } });
}

const t19Row = (name: string, body: (run: KeyedRun) => Promise<void>): void => keyedRow('t19', name, body);

t19Row('T19 two saves at one revision, project scope: the lock holder wins, the other is 409 stale', async ({ db, prisma, newKey }) => {
  const key = newKey();
  await seedProject(prisma, key, []);
  await seedDraft(prisma, key, P19_OLD_DOC, 1);

  const held = gate();
  const release = gate();
  const holder = withHooks(db, {
    afterLock: async () => {
      held.open();
      await release.wait;
    },
  });
  const first = settle(saveTokens(p19Ctx(holder), p19Project(key), { expectedRevision: 1, doc: P19_NEW_DOC }));
  await held.wait;
  const second = settle(saveTokens(p19Ctx(db), p19Project(key), { expectedRevision: 1, doc: P19_OTHER_DOC }));
  assert.equal(await untilBlocked(prisma, second), 'blocked', 'the second save must wait on the project row lock');
  release.open();

  const a = await first;
  const b = await second;
  assert.equal(a.ok, true, 'the lock holder must save');
  assert.deepEqual(a.ok ? a.value : null, { scope: key, revision: 2, changed: true });
  if (b.ok) assert.fail(`the second save at revision 1 must not succeed: ${JSON.stringify(b.value)}`);
  assertRefusal(b.error, 'CONFLICT', 'stale');
  assert.deepEqual(await draftState(prisma, key), { revision: 2, doc: canonicalStringify(P19_NEW_DOC) });
});

// S4 P19 with the S4 P7 fix: the draft row lock (lockDraft, FOR UPDATE) serializes the two first creates.
// Whichever save locks the absent key first creates; the other reads the current row or hits the unique key.
// Either way the loser is 409 stale. (No read barrier: the second save waits on the row lock, so a barrier
// that needs both to read before either continues cannot be met.)
t19Row('T19 concurrent first create, shared scope: the row lock serializes two creates, one wins, the other is 409 stale', async ({ db, prisma }) => {
  await clearSharedDraft(prisma);
  try {
    const a = settle(saveTokens(p19Ctx(db), P19_SHARED, { expectedRevision: 0, doc: P19_NEW_DOC }));
    const b = settle(saveTokens(p19Ctx(db), P19_SHARED, { expectedRevision: 0, doc: P19_OTHER_DOC }));
    const [ra, rb] = [await a, await b];

    const winners = [ra, rb].filter((outcome) => outcome.ok);
    assert.equal(winners.length, 1, 'exactly one create must win');
    const loser = ra.ok ? rb : ra;
    if (loser.ok) assert.fail('the loser of the first-create race must be refused');
    assertRefusal(loser.error, 'CONFLICT', 'stale');
    const winnerDoc = ra.ok ? P19_NEW_DOC : P19_OTHER_DOC;
    assert.deepEqual(await draftState(prisma, 'shared'), { revision: 1, doc: canonicalStringify(winnerDoc) });
  } finally {
    await clearSharedDraft(prisma);
  }
});

// Project scope: the second first-create waits on the project row lock. Its read may be the start
// snapshot (no row), so its create hits the unique key (P2002); if the read is current it sees revision 1.
// Either way the correct outcome is 409 stale.
t19Row('T19 concurrent first create, project scope: the second waits on the lock, then is 409 stale', async ({ db, prisma, newKey }) => {
  const key = newKey();
  await seedProject(prisma, key, []);

  const held = gate();
  const release = gate();
  const holder = withHooks(db, {
    afterLock: async () => {
      held.open();
      await release.wait;
    },
  });
  const first = settle(saveTokens(p19Ctx(holder), p19Project(key), { expectedRevision: 0, doc: P19_NEW_DOC }));
  await held.wait;
  const second = settle(saveTokens(p19Ctx(db), p19Project(key), { expectedRevision: 0, doc: P19_OTHER_DOC }));
  assert.equal(await untilBlocked(prisma, second), 'blocked', 'the second first-create must wait on the project row lock');
  release.open();

  const a = await first;
  const b = await second;
  assert.equal(a.ok, true, 'the lock holder must create revision 1');
  assert.deepEqual(a.ok ? a.value : null, { scope: key, revision: 1, changed: true });
  if (b.ok) assert.fail(`the second first-create must not succeed: ${JSON.stringify(b.value)}`);
  assertRefusal(b.error, 'CONFLICT', 'stale');
  assert.deepEqual(await draftState(prisma, key), { revision: 1, doc: canonicalStringify(P19_NEW_DOC) });
});

// Shared scope has no project lock, but it has the draft row lock. Two saves at revision 1 queue on that
// row: the second one's locking read sees revision 2 once the first commits, so it is 409 stale.
t19Row('T19 shared scope: two saves at revision 1 are serialized by the draft row lock, one writes revision 2, the other is 409 stale', async ({ db, prisma }) => {
  await clearSharedDraft(prisma);
  try {
    await seedDraft(prisma, 'shared', P19_OLD_DOC, 1);
    const a = settle(saveTokens(p19Ctx(db), P19_SHARED, { expectedRevision: 1, doc: P19_NEW_DOC }));
    const b = settle(saveTokens(p19Ctx(db), P19_SHARED, { expectedRevision: 1, doc: P19_OTHER_DOC }));
    const [ra, rb] = [await a, await b];

    const winners = [ra, rb].filter((outcome) => outcome.ok);
    assert.equal(winners.length, 1, 'exactly one save at revision 1 must win');
    const loser = ra.ok ? rb : ra;
    if (loser.ok) assert.fail('the loser at revision 1 must not succeed after the other save wrote revision 2');
    assertRefusal(loser.error, 'CONFLICT', 'stale');
    const winnerDoc = ra.ok ? P19_NEW_DOC : P19_OTHER_DOC;
    assert.deepEqual(await draftState(prisma, 'shared'), { revision: 2, doc: canonicalStringify(winnerDoc) });
  } finally {
    await clearSharedDraft(prisma);
  }
});

// P7 review finding. A save that starts (BEGIN) while the lock holder still holds the project row
// lock reads the draft at its start snapshot, which predates the holder's commit. The old document
// with the old expectedRevision then matches that stale snapshot. If the save returns "no change"
// before it compares with the latest revision, it succeeds with changed:false and revision 1, while
// the stored row is at revision 2. The correct outcome is 409 stale. This row asserts that outcome.
t19Row('T19 save that began before the lock holder committed: the old document at the old revision is 409 stale, not no change', async ({ db, prisma, newKey }) => {
  const key = newKey();
  await seedProject(prisma, key, []);
  await seedDraft(prisma, key, P19_OLD_DOC, 1);

  const held = gate();
  const release = gate();
  const holder = withHooks(db, {
    afterLock: async () => {
      held.open();
      await release.wait;
    },
  });
  const first = settle(saveTokens(p19Ctx(holder), p19Project(key), { expectedRevision: 1, doc: P19_NEW_DOC }));
  await held.wait;
  // Started while the holder holds the lock: its transaction is open and waiting on the project row.
  const second = settle(saveTokens(p19Ctx(db), p19Project(key), { expectedRevision: 1, doc: P19_OLD_DOC }));
  assert.equal(await untilBlocked(prisma, second), 'blocked', 'the late save must wait on the project row lock');
  release.open();

  const a = await first;
  const b = await second;
  assert.equal(a.ok, true, 'the lock holder must save revision 2');
  assert.deepEqual(a.ok ? a.value : null, { scope: key, revision: 2, changed: true });
  if (b.ok) {
    assert.fail(
      `the old document at revision 1 must be 409 stale (the row is at revision 2), got ${JSON.stringify(b.value)}`,
    );
  }
  assertRefusal(b.error, 'CONFLICT', 'stale');
  assert.deepEqual(await draftState(prisma, key), { revision: 2, doc: canonicalStringify(P19_NEW_DOC) });
});
