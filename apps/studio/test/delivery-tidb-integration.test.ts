import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { TokenSetDoc } from '@parker2808/cms-core/release';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import { createDb, getOutboxDrainDb } from '../src/server/db/index.ts';
import { assertExactDatabaseUrl } from '../src/server/db/studio-db-target.ts';
import type { OutboxDrainDb, OutboxScope, StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { type OutboxDrainDeps, type OutboxSend, runOutboxDrain } from '../src/server/delivery/drain.ts';
import { putWebhookConfig, testWebhook, type WebhookCtx } from '../src/server/delivery/webhook-config.ts';
import { decryptWebhookSecret, type WebhookKeyEnv } from '../src/server/delivery/webhook-secret.ts';
import type { WebhookRequest } from '../src/server/delivery/webhook-send.ts';
import { moveChannel } from '../src/server/projects/channel-pointer.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { createDeliveryToken, DELIVERY_TOKEN_ACTIVE_LIMIT, type DeliveryTokenCtx, revokeDeliveryToken } from '../src/server/projects/delivery-tokens.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { type PublishCtx, publishRelease } from '../src/server/releases/publish.ts';
import { plainReleaseReader, readReleaseSnapshot } from '../src/server/releases/release-snapshot.ts';
import type { IntegrationPrismaClient } from './studio-integration-db-access.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';

// S6 P7 (design section 6, Revision 1 R1.2 item 6): real-TiDB rows for the Outbox enqueue inside the publish and
// move transactions. O1 atomicity, O2 publish versus a rollback on the same channel, O3 a webhook committed
// after the publish took the head lock. The publish-family rows and their lock-wait probes follow the S5 P8
// harness (release-tidb-integration.test.ts). A paused holder keeps its transaction open at a named point; the
// second transaction must show up in information_schema.DATA_LOCK_WAITS. Holders are released in finally.
// No fixed sleeps decide the order. Global release state is reset, so this suite runs only on the disposable
// CI database (studio_gate_chain); the guard below refuses any other URL before a connection is made.

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const TIMEOUT_MS = 180_000;
const TX_OPTIONS = { maxWait: 5000, timeout: 30_000 };
const WAIT_POLL_MS = 20;
const WAIT_LIMIT_MS = 30_000;

const OWNER: AuthenticatedActor = { memberId: 'm-s6p7-owner', role: 'owner', projects: {} };
const releases = releasePort;

// Doc values chosen to pass the blocking checks: spacing only, so no colour contrast applies.
const DOC_A: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.5 } } } };
const DOC_B: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.75 } } } };

const REQUIRED_DATABASE = 'studio_gate_chain';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Refuses unless the URL names a loopback host and the CI database (studio_gate_chain). The rows delete release
 * state, so a URL that is not the disposable CI database must never reach a connection. The message never echoes the URL.
 */
export function assertDisposableTidbUrl(url: string): void {
  // Exact string first: a padded value parses under new URL but reaches the adapter untrimmed.
  assertExactDatabaseUrl(url);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('refusing: STUDIO_TIDB_TEST_URL is not a URL');
  }
  // The adapter applies every query parameter over the host, port and database, so the raw string is checked:
  // no fragment, and no parameter other than sslaccept.
  if (url.includes('#')) {
    throw new Error('refusing: STUDIO_TIDB_TEST_URL has a fragment');
  }
  for (const name of parsed.searchParams.keys()) {
    if (name !== 'sslaccept') {
      throw new Error('refusing: STUDIO_TIDB_TEST_URL has a query parameter other than sslaccept');
    }
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error('refusing: STUDIO_TIDB_TEST_URL host is not loopback');
  }
  if (parsed.pathname.replace(/^\//, '') !== REQUIRED_DATABASE) {
    throw new Error(`refusing: STUDIO_TIDB_TEST_URL database must be ${REQUIRED_DATABASE}`);
  }
}

// Pure check: runs with or without a database. It proves the guard refuses before any connection is made.
test('S6 P7 guard: only a loopback studio_gate_chain URL passes, and a refusal never echoes the URL', () => {
  assert.doesNotThrow(() => assertDisposableTidbUrl('mysql://root@localhost:4000/studio_gate_chain'));
  assert.doesNotThrow(() => assertDisposableTidbUrl('mysql://root@[::1]:4000/studio_gate_chain?sslaccept=strict'));
  const refused = [
    'mysql://root@db.example.com:4000/studio_gate_chain',
    'mysql://root@localhost:4000/studio_gate',
    'mysql://root@localhost:4000/',
    'not a url',
    'mysql://root@localhost:4000/studio_gate_chain?database=other_db',
    'mysql://root@localhost:4000/studio_gate_chain#fragment',
    ' mysql://root@localhost:4000/studio_gate_chain',
  ];
  for (const url of refused) {
    assert.throws(
      () => assertDisposableTidbUrl(url),
      (error: unknown) => error instanceof Error && !error.message.includes(url),
    );
  }
});

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

function settle<T>(work: Promise<T>): Promise<Outcome<T>> {
  return work.then(
    (value): Outcome<T> => ({ ok: true, value }),
    (error: unknown): Outcome<T> => ({ ok: false, error }),
  );
}

/** The failure text of a settled outcome, for an assertion message; 'returned' when it succeeded. */
function failureOf(outcome: Outcome<unknown>): string {
  if ('error' in outcome) return String(outcome.error);
  return 'returned';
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

type Gate = { open: () => void; wait: Promise<void> };

function gate(): Gate {
  const latch: { open?: () => void } = {};
  const wait = new Promise<void>((resolve) => {
    latch.open = resolve;
  });
  const made: Gate = { open: () => latch.open?.(), wait };
  activeGates.push(made);
  return made;
}

// Every gate made by the current row. The row opens them in finally, so a failed setup never leaves a holder
// paused with its locks held.
const activeGates: Gate[] = [];

// Waits for a holder to reach its pause. If the holder finished first, the row fails now with that outcome.
async function untilPaused(paused: Gate, holder: Promise<Outcome<unknown>>): Promise<void> {
  const early = await Promise.race([paused.wait.then(() => null), holder]);
  if (early !== null) {
    assert.fail(`the holder finished before its pause point: ${failureOf(early)}`);
  }
}

/**
 * Resolves 'blocked' once TiDB reports `table` in DATA_LOCK_WAITS, or 'settled' if the work finished first.
 * The table is read from KEY_INFO (JSON, documented in TiDB 8.5 as db_name / table_name).
 */
async function expectBlocked(prisma: IntegrationPrismaClient, work: Promise<unknown>, table: string): Promise<'blocked' | 'settled'> {
  let settled = false;
  void work.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  const deadline = Date.now() + WAIT_LIMIT_MS;
  while (Date.now() < deadline) {
    if (settled) return 'settled';
    const rows = await prisma.$queryRaw<{ waiting: bigint | number }[]>`
      SELECT COUNT(*) AS waiting
      FROM information_schema.DATA_LOCK_WAITS
      WHERE JSON_UNQUOTE(JSON_EXTRACT(KEY_INFO, '$.table_name')) = ${table}`;
    if (Number(rows[0]?.waiting ?? 0) >= 1) return 'blocked';
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
  throw new Error(`no transaction waited on ${table} nor settled within ${WAIT_LIMIT_MS} ms`);
}

/**
 * Pause points of one publish transaction. Each pause runs after the named call returned, so the locks it took
 * are held while the holder waits on its gate.
 */
type Hooks = {
  /** After lockReleaseHead returned: the head row is locked and no project lock is taken yet. */
  afterHead?: () => Promise<void>;
  /** After the Outbox enqueue returned: the moves and the rows are written, the transaction has not committed. */
  afterEnqueue?: () => Promise<void>;
  /** The enqueue throws after its insert, so the whole publish must roll back (O1). */
  failAfterEnqueue?: boolean;
  /** Receives the row count each enqueue returned, before any forced failure (O1 proves the insert ran). */
  enqueued?: number[];
};

function hookTx(tx: StudioTx, hooks: Hooks): StudioTx {
  const overrides: Record<string, unknown> = {};
  if (hooks.afterHead) {
    const pause = hooks.afterHead;
    const original = tx.lockReleaseHead.bind(tx);
    overrides.lockReleaseHead = async () => {
      const head = await original();
      await pause();
      return head;
    };
  }
  if (hooks.afterEnqueue || hooks.failAfterEnqueue) {
    const original = tx.enqueueOutbox.bind(tx);
    overrides.enqueueOutbox = async (scope: OutboxScope) => {
      const inserted = await original(scope);
      hooks.enqueued?.push(inserted);
      if (hooks.afterEnqueue) await hooks.afterEnqueue();
      if (hooks.failAfterEnqueue) throw new Error('forced after enqueue');
      return inserted;
    };
  }
  return overlay(tx, overrides);
}

// The real wrapped db, with every transaction's callback receiving hooked tx members.
function withHooks(db: StudioDb, hooks: Hooks): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options: unknown,
  ) => Promise<unknown>;
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options: unknown) =>
      transaction((tx) => fn(hookTx(tx, hooks)), options),
  });
}

function uniqueKey(prefix: string): string {
  return `${prefix}-${randomBytes(6).toString('hex')}`;
}

function ctxFor(db: StudioDb): ServiceCtx {
  return { db, actor: OWNER, requestId: 'req-s6p7', clientIp: null, releases };
}

function publishCtx(db: StudioDb): PublishCtx {
  return { db, actor: OWNER, requestId: 'req-s6p7', clientIp: null, now: () => new Date() };
}

/** Global release state is reset before each row, so the publish snapshot sees only this row's projects and drafts. */
async function resetReleaseState(prisma: IntegrationPrismaClient): Promise<void> {
  assertDisposableTidbUrl(tidbUrl ?? '');
  await prisma.channelMove.deleteMany({ where: { reason: 'publish' } });
  await prisma.releaseProjectChecksum.deleteMany({});
  await prisma.releaseItem.deleteMany({});
  await prisma.itemBlob.deleteMany({});
  await prisma.release.deleteMany({});
  await prisma.$executeRaw`DELETE FROM \`ReleaseHead\` WHERE \`id\` = 'head'`;
  await prisma.draft.deleteMany({ where: { kind: 'tokens' } });
}

async function resetHeadToEmpty(prisma: IntegrationPrismaClient): Promise<void> {
  await prisma.$executeRaw`INSERT INTO \`ReleaseHead\` (\`id\`, \`seq\`) VALUES ('head', 0) ON DUPLICATE KEY UPDATE \`id\` = \`id\``;
  await prisma.$executeRaw`UPDATE \`ReleaseHead\` SET \`releaseId\` = NULL, \`seq\` = 0 WHERE \`id\` = 'head'`;
}

/** Removes one row's project and its Outbox, webhook, history and audit rows. Runs only after the URL guard. */
async function dropTestProject(prisma: IntegrationPrismaClient, key: string): Promise<void> {
  assertDisposableTidbUrl(tidbUrl ?? '');
  const project = await prisma.project.findUnique({ where: { key }, select: { id: true } });
  await prisma.channelMove.deleteMany({ where: { projectKey: key } }).catch(() => undefined);
  await prisma.draft.deleteMany({ where: { kind: 'tokens', scope: key } }).catch(() => undefined);
  if (project) {
    await prisma.deliveryToken.deleteMany({ where: { projectId: project.id } }).catch(() => undefined);
    await prisma.outbox.deleteMany({ where: { projectId: project.id } }).catch(() => undefined);
    await prisma.projectWebhook.deleteMany({ where: { projectId: project.id } }).catch(() => undefined);
    await prisma.auditLog.deleteMany({ where: { projectId: project.id } }).catch(() => undefined);
    await prisma.channel.deleteMany({ where: { projectId: project.id } }).catch(() => undefined);
    await prisma.project.deleteMany({ where: { id: project.id } }).catch(() => undefined);
  }
}

async function seedProject(prisma: IntegrationPrismaClient, key: string): Promise<string> {
  const project = await prisma.project.create({
    data: { key, name: 'S6 P7 project', imageHosts: [], packageVersion: '0.2.0' },
  });
  // A latest production channel with no release yet: revision 1 by the schema default.
  await prisma.channel.create({ data: { projectId: project.id, name: 'production', policy: 'latest' } });
  return project.id;
}

/** A webhook row with synthetic values; the secret cipher is a placeholder, never a real secret. */
function webhookData(projectId: string) {
  return {
    projectId,
    url: 'https://hooks.example.test/cms',
    secretCipher: 'synthetic-cipher-for-test',
    keyVer: 1,
    enabled: true,
  };
}

async function seedDraft(prisma: IntegrationPrismaClient, scope: string, doc: TokenSetDoc, revision: number): Promise<string> {
  const row = await prisma.draft.create({
    data: {
      kind: 'tokens',
      scope,
      key: 'default',
      doc: doc as never,
      checksum: 's6p7-seed',
      revision,
      updatedById: OWNER.memberId,
    },
    select: { id: true },
  });
  return row.id;
}

/** The publish's own view of the committed state, read with the plain reader the review uses. */
async function currentChecksum(db: StudioDb): Promise<string> {
  const read = await db.$transaction(async (tx) => readReleaseSnapshot(plainReleaseReader(tx)), TX_OPTIONS);
  return read.draftSetChecksum;
}

async function headState(prisma: IntegrationPrismaClient): Promise<{ releaseId: string | null; seq: number }> {
  const rows = await prisma.$queryRaw<Array<{ releaseId: string | null; seq: number }>>`
    SELECT \`releaseId\`, \`seq\` FROM \`ReleaseHead\` WHERE \`id\` = 'head'`;
  return rows[0] ?? { releaseId: null, seq: 0 };
}

async function releaseRowsFor(prisma: IntegrationPrismaClient, idempotencyKey: string) {
  return prisma.release.findMany({ where: { idempotencyKey }, select: { id: true, seq: true } });
}

/** Runs one row on a fresh handle, with clean release state and a deterministic head, then drops its keys. */
function outboxRow(name: string, body: (run: { db: StudioDb; prisma: IntegrationPrismaClient; newKey: (p: string) => string }) => Promise<void>): void {
  test(name, { timeout: TIMEOUT_MS }, async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    // Refuses before any connection or delete unless the URL is the loopback CI database.
    assertDisposableTidbUrl(tidbUrl);
    const db = createDb({ url: tidbUrl });
    const prisma = integrationPrisma(db);
    const keys: string[] = [];
    const newKey = (prefix: string) => {
      const key = uniqueKey(prefix);
      keys.push(key);
      return key;
    };
    try {
      await resetReleaseState(prisma);
      await resetHeadToEmpty(prisma);
      await body({ db, prisma, newKey });
    } finally {
      for (const paused of activeGates.splice(0)) paused.open();
      await resetReleaseState(prisma).catch(() => undefined);
      await resetHeadToEmpty(prisma).catch(() => undefined);
      for (const key of keys) {
        await dropTestProject(prisma, key).catch(() => undefined);
      }
      await db.$disconnect();
    }
  });
}

// ---------------------------------------------------------------------------------------------
// O1: atomicity. A publish whose enqueue throws after its insert leaves no release and no Outbox row.
// ---------------------------------------------------------------------------------------------

outboxRow('S6 P7 O1: a publish that fails after the Outbox insert leaves no release, no head move and no Outbox row', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p7-o1');
  const projectId = await seedProject(prisma, key);
  await prisma.projectWebhook.create({ data: webhookData(projectId) });
  await seedDraft(prisma, key, DOC_A, 1);
  const idempotencyKey = randomUUID();
  const body = { idempotencyKey, draftSetChecksum: await currentChecksum(db), notes: null };

  const enqueued: number[] = [];
  const failing = withHooks(db, { failAfterEnqueue: true, enqueued });
  const outcome = await settle(publishRelease(publishCtx(failing), body));
  assert.equal(outcome.ok, false, 'the publish must fail');
  if (outcome.ok) return;
  assert.equal((outcome.error as Error).message, 'forced after enqueue');
  // The insert really ran before the forced failure: one row for the one channel with a webhook.
  assert.deepEqual(enqueued, [1], 'the enqueue inserted one row before the publish failed');

  assert.equal((await releaseRowsFor(prisma, idempotencyKey)).length, 0, 'no release row survives the rollback');
  assert.deepEqual(await headState(prisma), { releaseId: null, seq: 0 }, 'the head does not move');
  assert.equal(await prisma.outbox.count({ where: { projectId } }), 0, 'no Outbox row survives the rollback');
});

// ---------------------------------------------------------------------------------------------
// O2: a publish paused after its enqueue holds the project; a rollback of the same channel waits on that row.
// The two Outbox rows carry the two revisions the channel passed through, in the order the transactions ran.
// ---------------------------------------------------------------------------------------------

outboxRow('S6 P7 O2: a move queued behind a publish paused after its enqueue is refused as stale; a move on the new revision then leaves two Outbox rows', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p7-o2');
  const projectId = await seedProject(prisma, key);
  const draftId = await seedDraft(prisma, key, DOC_A, 1);
  const first = await publishRelease(publishCtx(db), { idempotencyKey: randomUUID(), draftSetChecksum: await currentChecksum(db), notes: null });
  const firstId = first.id;
  // The webhook exists only from here, so the first publish wrote no Outbox row.
  await prisma.projectWebhook.create({ data: webhookData(projectId) });
  await prisma.draft.update({ where: { id: draftId }, data: { doc: DOC_B as never, checksum: 's6p7-o2-b', revision: 2 } });

  const before = (await prisma.channel.findFirst({ where: { projectId, name: 'production' }, select: { revision: true } }))?.revision;
  assert.equal(typeof before, 'number');
  const paused = gate();
  const release = gate();
  const holder = withHooks(db, {
    afterEnqueue: async () => {
      paused.open();
      await release.wait;
    },
  });
  const secondBody = { idempotencyKey: randomUUID(), draftSetChecksum: await currentChecksum(db), notes: null };
  const publish = settle(publishRelease(publishCtx(holder), secondBody));
  await untilPaused(paused, publish);

  // The publish moves the channel to before + 1 and commits after this move is queued. The queued move names
  // `before`, the revision its snapshot predates. Once it gets the project lock it sees before + 1 and is refused
  // as stale, so it writes no history row and no Outbox row.
  const queued = settle(
    moveChannel(ctxFor(db), key, 'production', { toReleaseId: firstId, reason: 'manual', expectedRevision: before ?? 0 }),
  );
  try {
    assert.equal(await expectBlocked(prisma, queued, 'Project'), 'blocked', 'the move must wait on the project row the publish holds');
  } finally {
    release.open();
  }
  const published = await publish;
  const stale = await queued;
  assert.equal(published.ok, true, `the publish must succeed: ${failureOf(published)}`);
  assert.equal(stale.ok, false, 'a move that names the pre-publish revision must be refused');
  if (stale.ok) return;
  assert.ok(stale.error instanceof StudioHandlerError, 'the refusal comes from the service, not the database');
  assert.deepEqual([stale.error.code, stale.error.reason], ['CONFLICT', 'stale']);
  assert.equal(await prisma.outbox.count({ where: { projectId } }), 1, 'the refused move wrote no Outbox row; only the publish row exists');

  // The move that names the revision the publish left runs now, after the publish committed.
  const moved = await moveChannel(ctxFor(db), key, 'production', {
    toReleaseId: firstId,
    reason: 'manual',
    expectedRevision: (before ?? 0) + 1,
  });
  assert.deepEqual(moved, { name: 'production', revision: (before ?? 0) + 2, changed: true });
  if (!published.ok) return;

  const rows = await prisma.outbox.findMany({
    where: { projectId },
    orderBy: { channelRevision: 'asc' },
    select: { event: true, channelRevision: true, releaseId: true },
  });
  assert.deepEqual(
    rows.map((row) => [row.event, row.channelRevision, row.releaseId]),
    [
      ['release.published', (before ?? 0) + 1, published.value.id],
      ['channel.moved', (before ?? 0) + 2, firstId],
    ],
    'one row per revision, in the order the transactions committed',
  );
  const channel = await prisma.channel.findFirst({ where: { projectId, name: 'production' }, select: { revision: true, releaseId: true } });
  assert.equal(channel?.revision, (before ?? 0) + 2);
  assert.equal(channel?.releaseId, firstId);
  const history = await prisma.channelMove.count({ where: { projectKey: key, channelName: 'production' } });
  assert.equal(history, 3, 'one history row per move: the first publish, the second publish and the manual move');
});

// ---------------------------------------------------------------------------------------------
// O3: a webhook committed after the publish took the head lock but before its project locks is seen by the enqueue.
// The expected result is one Outbox row. A snapshot read that missed the row would leave none.
// ---------------------------------------------------------------------------------------------

outboxRow('S6 P7 O3: a webhook committed while the publish is paused after the head lock still gets one Outbox row', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p7-o3');
  const projectId = await seedProject(prisma, key);
  await seedDraft(prisma, key, DOC_A, 1);
  const body = { idempotencyKey: randomUUID(), draftSetChecksum: await currentChecksum(db), notes: null };

  const paused = gate();
  const release = gate();
  const holder = withHooks(db, {
    afterHead: async () => {
      paused.open();
      await release.wait;
    },
  });
  const publish = settle(publishRelease(publishCtx(holder), body));
  await untilPaused(paused, publish);

  // The webhook writer takes the project lock first, as the webhook service does (S6 P8), then writes and commits.
  // The publish holds only the head lock here, so this does not wait.
  await prisma.$transaction(
    async (p) => {
      await p.$queryRaw`SELECT \`id\` FROM \`Project\` WHERE \`key\` = ${key} FOR UPDATE`;
      await p.projectWebhook.create({ data: webhookData(projectId) });
    },
    TX_OPTIONS,
  );
  release.open();
  const outcome = await publish;
  assert.equal(outcome.ok, true, `the publish must succeed: ${failureOf(outcome)}`);
  if (!outcome.ok) return;

  const rows = await prisma.outbox.findMany({ where: { projectId }, select: { event: true, releaseId: true, channelRevision: true } });
  assert.deepEqual(
    rows.map((row) => [row.event, row.releaseId, row.channelRevision]),
    [['release.published', outcome.value.id, 2]],
    'exactly one row for the channel the publish moved',
  );
});

// ---------------------------------------------------------------------------------------------
// S6 P8 (Revision 1 R1.2 items 1 and 4): webhook rotation under the project lock, on real TiDB.
// R1: two callers rotate at once. The first holds the project lock and its ProjectWebhook row, paused after the
// locking read. The second must wait on the Project row (lock-wait probe). When the first commits, the second reads
// the window the first opened and answers 409 rotation_pending. One rotation is audited and one previous kept.
// R2: sequential: a rotation inside the window is 409; dropPrevious rotates and clears the previous secret.
// ---------------------------------------------------------------------------------------------

// Keys are generated for the run; no key or secret literal is committed.
const WEBHOOK_ENV: WebhookKeyEnv = { WEBHOOK_KEY_CURRENT: '1', WEBHOOK_KEY_1: randomBytes(32).toString('hex') };
const WEBHOOK_URL = 'https://hooks.example.test/s6p8';

function webhookCtx(db: StudioDb, at: Date): WebhookCtx {
  return { db, actor: OWNER, requestId: 'req-s6p8', clientIp: null, now: () => at, env: WEBHOOK_ENV };
}

/** The db whose webhook transactions pause after the ProjectWebhook locking read returns (the row is held). */
function pausedAfterWebhookLock(db: StudioDb, afterLock: () => Promise<void>): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options: unknown,
  ) => Promise<unknown>;
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options: unknown) =>
      transaction((tx) => {
        const original = tx.lockProjectWebhook.bind(tx);
        const hooked = overlay(tx, {
          lockProjectWebhook: async (projectId: string) => {
            const row = await original(projectId);
            await afterLock();
            return row;
          },
        });
        return fn(hooked);
      }, options),
  });
}

outboxRow('S6 P8 R1: two callers rotate at once; the second waits on the project lock and answers 409 rotation_pending', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p8-race');
  const projectId = await seedProject(prisma, key);
  const at = new Date();
  const created = await putWebhookConfig(webhookCtx(db, at), key, { url: WEBHOOK_URL });
  assert.match(created.secret ?? '', /^cmsw_/);
  const before = await prisma.projectWebhook.findUnique({ where: { projectId } });
  assert.ok(before, 'the webhook row exists before the race');

  const paused = gate();
  const release = gate();
  const holderDb = pausedAfterWebhookLock(db, async () => {
    paused.open();
    await release.wait;
  });
  const holder = settle(putWebhookConfig(webhookCtx(holderDb, at), key, { rotateSecret: true }));
  await untilPaused(paused, holder);

  const waiter = settle(putWebhookConfig(webhookCtx(db, at), key, { rotateSecret: true }));
  try {
    assert.equal(await expectBlocked(prisma, waiter, 'Project'), 'blocked', 'the second rotation must wait on the project row the first holds');
  } finally {
    release.open();
  }
  const first = await holder;
  const second = await waiter;
  assert.equal(first.ok, true, `the first rotation must succeed: ${failureOf(first)}`);
  assert.equal(second.ok, false, 'the second rotation must be refused inside the window');
  assert.ok(second.error instanceof StudioHandlerError, 'the refusal comes from the service, not the database');
  assert.deepEqual([second.error.code, second.error.reason], ['CONFLICT', 'rotation_pending']);

  const after = await prisma.projectWebhook.findUnique({ where: { projectId } });
  assert.ok(after, 'the webhook row survives the race');
  assert.equal(after.previousSecretCipher, before.secretCipher, 'the previous secret is the one the first rotation displaced');
  assert.notEqual(after.secretCipher, before.secretCipher);
  assert.equal(
    decryptWebhookSecret(after.secretCipher, projectId, after.keyVer, WEBHOOK_ENV),
    first.value.secret,
    'the stored current secret is the one the first caller was shown',
  );
  assert.equal(
    await prisma.auditLog.count({ where: { projectId, action: 'delivery.webhook.rotate' } }),
    1,
    'one rotation is audited; the refused one writes no row',
  );
});

outboxRow('S6 P8 R2: a rotation inside the window answers 409; dropPrevious rotates and clears the previous secret', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p8-window');
  const projectId = await seedProject(prisma, key);
  const at = new Date();
  await putWebhookConfig(webhookCtx(db, at), key, { url: WEBHOOK_URL });
  await putWebhookConfig(webhookCtx(db, at), key, { rotateSecret: true });
  const inside = await settle(putWebhookConfig(webhookCtx(db, new Date(at.getTime() + 60_000)), key, { rotateSecret: true }));
  assert.equal(inside.ok, false, 'a second rotation inside the window must be refused');
  if (inside.ok) return;
  assert.deepEqual(
    [(inside.error as StudioHandlerError).code, (inside.error as StudioHandlerError).reason],
    ['CONFLICT', 'rotation_pending'],
  );
  const held = await prisma.projectWebhook.findUnique({ where: { projectId } });
  assert.ok(held?.previousSecretCipher, 'the refused rotation leaves the previous secret in place');

  const dropped = await putWebhookConfig(webhookCtx(db, new Date(at.getTime() + 60_000)), key, { rotateSecret: true, dropPrevious: true });
  assert.match(dropped.secret ?? '', /^cmsw_/);
  assert.equal(dropped.webhook.previousSecretActive, false);
  const cleared = await prisma.projectWebhook.findUnique({ where: { projectId } });
  assert.equal(cleared?.previousSecretCipher, null);
  assert.equal(cleared?.previousKeyVer, null);
  assert.equal(cleared?.previousExpiresAt, null);
});

// S6 P8 R3 (review P2 of dd184e5): two test sends at once. The first is paused after its locking count of the window's
// test-send rows (it holds the project lock). The second must wait on the Project row. After the first commits, the
// second counts that committed row and is limited (429), so exactly one ping is sent. The sender is injected: no network.
/** The db whose test sends pause after the FOR UPDATE count returns (the project lock and the count are held). */
function pausedAfterTestCount(db: StudioDb, afterCount: () => Promise<void>): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options: unknown,
  ) => Promise<unknown>;
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options: unknown) =>
      transaction((tx) => {
        const original = tx.countRecentWebhookTestsForUpdate.bind(tx);
        const hooked = overlay(tx, {
          countRecentWebhookTestsForUpdate: async (projectId: string, since: Date) => {
            const count = await original(projectId, since);
            await afterCount();
            return count;
          },
        });
        return fn(hooked);
      }, options),
  });
}

outboxRow('S6 P8 R3: two concurrent test sends; the second waits on the project lock and is limited (429), so one ping is sent', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p8-test');
  const projectId = await seedProject(prisma, key);
  const at = new Date();
  await putWebhookConfig(webhookCtx(db, at), key, { url: WEBHOOK_URL });
  const sent: string[] = [];
  const send = async (request: WebhookRequest) => {
    sent.push(request.url);
    return { ok: true as const, status: 204 };
  };

  const paused = gate();
  const release = gate();
  const holderDb = pausedAfterTestCount(db, async () => {
    paused.open();
    await release.wait;
  });
  const holder = settle(testWebhook({ ...webhookCtx(holderDb, at), send }, key));
  await untilPaused(paused, holder);

  const waiter = settle(testWebhook({ ...webhookCtx(db, at), send }, key));
  try {
    assert.equal(await expectBlocked(prisma, waiter, 'Project'), 'blocked', 'the second test send must wait on the project row the first holds');
  } finally {
    release.open();
  }
  const first = await holder;
  const second = await waiter;
  assert.equal(first.ok, true, `the first test send must succeed: ${failureOf(first)}`);
  assert.deepEqual(first.value, { ok: true });
  assert.equal(second.ok, false, 'the second test send must be limited');
  assert.ok(second.error instanceof StudioHandlerError, 'the refusal comes from the service, not the database');
  assert.deepEqual([second.error.code, second.error.reason], ['RATE_LIMITED', null]);
  assert.deepEqual(sent, [WEBHOOK_URL], 'exactly one ping is sent');
  assert.equal(
    await prisma.auditLog.count({ where: { projectId, action: 'delivery.webhook.test' } }),
    1,
    'one test send is audited; the limited one writes no row',
  );
});

// ---------------------------------------------------------------------------------------------
// S6 P5 (Revision 1 R1.2 item 4, R1.5 P5 row): two callers race for the token cap and for one revoke. The first
// caller is paused inside its transaction, after its locked read. The second caller must show up in
// DATA_LOCK_WAITS on the Project row before the first may commit, so its transaction had begun before that commit:
// the snapshot condition under which a plain read would still see the old state. Real service calls throughout;
// only the pause is a hook. Expected to fail without the lock (a plain count, or no project lock): both callers
// would then succeed. Not run locally (no database here); CI on the disposable database is the evidence.
// ---------------------------------------------------------------------------------------------

const TOKEN_OWNER: AuthenticatedActor = { memberId: 'm-s6p5-owner', role: 'owner', projects: {} };

type TokenHooks = {
  /** After the active-count read returned: the project lock and the counted rows are held. */
  afterCount?: () => Promise<void>;
  /** After the locked token read returned: the project lock and the token row are held. */
  afterTokenLock?: () => Promise<void>;
};

function hookTokenTx(tx: StudioTx, hooks: TokenHooks): StudioTx {
  const overrides: Record<string, unknown> = {};
  if (hooks.afterCount) {
    const pause = hooks.afterCount;
    const original = tx.countActiveDeliveryTokensForUpdate.bind(tx);
    overrides.countActiveDeliveryTokensForUpdate = async (projectId: string) => {
      const count = await original(projectId);
      await pause();
      return count;
    };
  }
  if (hooks.afterTokenLock) {
    const pause = hooks.afterTokenLock;
    const original = tx.lockDeliveryToken.bind(tx);
    overrides.lockDeliveryToken = async (projectId: string, tokenId: string) => {
      const row = await original(projectId, tokenId);
      await pause();
      return row;
    };
  }
  return overlay(tx, overrides);
}

/** The real wrapped db, with every transaction's callback receiving the hooked tx members. */
function withTokenHooks(db: StudioDb, hooks: TokenHooks): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options: unknown,
  ) => Promise<unknown>;
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options: unknown) =>
      transaction((tx) => fn(hookTokenTx(tx, hooks)), options),
  });
}

function tokenCtx(db: StudioDb): DeliveryTokenCtx {
  return { db, actor: TOKEN_OWNER, requestId: 'req-s6p5', clientIp: null };
}

/** One active token row with synthetic values: the prefix is 12 characters, the hash is random, never a real token. */
async function seedToken(prisma: IntegrationPrismaClient, projectId: string, label: string): Promise<string> {
  const row = await prisma.deliveryToken.create({
    data: {
      projectId,
      prefix: `cmsd_${randomBytes(4).toString('hex').slice(0, 7)}`,
      hash: randomBytes(32).toString('hex'),
      label,
      createdById: TOKEN_OWNER.memberId,
    },
    select: { id: true },
  });
  return row.id;
}

/** Runs one token row on a fresh handle. Its project and tokens are removed in finally, after the holders are released. */
function tokenRow(name: string, body: (run: { db: StudioDb; prisma: IntegrationPrismaClient; newKey: (p: string) => string }) => Promise<void>): void {
  test(name, { timeout: TIMEOUT_MS }, async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      t.skip('Set STUDIO_TIDB_TEST_URL for TiDB integration tests');
      return;
    }
    // Refuses before any connection or delete unless the URL is the loopback CI database.
    assertDisposableTidbUrl(tidbUrl);
    const db = createDb({ url: tidbUrl });
    const prisma = integrationPrisma(db);
    const keys: string[] = [];
    const newKey = (prefix: string) => {
      const key = uniqueKey(prefix);
      keys.push(key);
      return key;
    };
    try {
      await body({ db, prisma, newKey });
    } finally {
      for (const paused of activeGates.splice(0)) paused.open();
      for (const key of keys) {
        await dropTestProject(prisma, key).catch(() => undefined);
      }
      await db.$disconnect();
    }
  });
}

tokenRow('S6 P5 cap race: with nine active tokens, of two creators the first is created and the second is 409 limit_reached; ten stay active', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p5-cap');
  const projectId = await seedProject(prisma, key);
  for (let index = 0; index < DELIVERY_TOKEN_ACTIVE_LIMIT - 1; index += 1) {
    await seedToken(prisma, projectId, `seed ${index}`);
  }

  const paused = gate();
  const release = gate();
  const first = settle(
    createDeliveryToken(
      tokenCtx(withTokenHooks(db, {
        afterCount: async () => {
          paused.open();
          await release.wait;
        },
      })),
      key,
      { label: 'first' },
    ),
  );
  await untilPaused(paused, first);
  const second = settle(createDeliveryToken(tokenCtx(db), key, { label: 'second' }));
  try {
    assert.equal(await expectBlocked(prisma, second, 'Project'), 'blocked', 'the second creator must wait on the project row the first holds');
  } finally {
    release.open();
  }
  const [created, refused] = await Promise.all([first, second]);
  assert.equal(created.ok, true, `the first creator must succeed: ${failureOf(created)}`);
  assert.equal(refused.ok, false, 'the second creator must be refused');
  if (refused.ok) return;
  assert.ok(refused.error instanceof StudioHandlerError, `the refusal must be a handler error: ${failureOf(refused)}`);
  assert.equal(refused.error.code, 'CONFLICT');
  assert.equal(refused.error.reason, 'limit_reached');
  assert.equal(await prisma.deliveryToken.count({ where: { projectId, revokedAt: null } }), DELIVERY_TOKEN_ACTIVE_LIMIT, 'exactly the cap stays active');
  assert.equal(await prisma.auditLog.count({ where: { projectId, action: 'delivery.token.create' } }), 1, 'one create audit row');
});

tokenRow('S6 P5 revoke race: two revokes of one token write one audit row and one revokedAt, and both answers carry that time', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p5-revoke');
  const projectId = await seedProject(prisma, key);
  const tokenId = await seedToken(prisma, projectId, 'to revoke');

  const paused = gate();
  const release = gate();
  const first = settle(
    revokeDeliveryToken(
      tokenCtx(withTokenHooks(db, {
        afterTokenLock: async () => {
          paused.open();
          await release.wait;
        },
      })),
      key,
      tokenId,
    ),
  );
  await untilPaused(paused, first);
  const second = settle(revokeDeliveryToken(tokenCtx(db), key, tokenId));
  try {
    assert.equal(await expectBlocked(prisma, second, 'Project'), 'blocked', 'the second revoke must wait on the project row the first holds');
  } finally {
    release.open();
  }
  const [revoked, again] = await Promise.all([first, second]);
  assert.equal(revoked.ok, true, `the first revoke must succeed: ${failureOf(revoked)}`);
  assert.equal(again.ok, true, `the second revoke answers from the locked row: ${failureOf(again)}`);
  if (!revoked.ok || !again.ok) return;

  const stored = await prisma.deliveryToken.findUnique({ where: { id: tokenId }, select: { revokedAt: true } });
  assert.equal(stored?.revokedAt?.getTime(), revoked.value.revokedAt.getTime(), 'the stored time is the first revoke\'s');
  assert.equal(again.value.revokedAt.getTime(), revoked.value.revokedAt.getTime(), 'the second answer carries the same time');
  const audits = await prisma.auditLog.findMany({ where: { projectId, action: 'delivery.token.revoke' }, select: { targetId: true } });
  assert.deepEqual(audits.map((row) => row.targetId), [tokenId], 'one revoke audit row, for the one token');
});

// ---------------------------------------------------------------------------------------------
// S6 P9 (design section 6, Revision 1 R1.2 items 5 and 6): the Outbox drain on real TiDB.
// O4 double claim: two drainers read the same candidates; the one that claims second sends nothing.
// O5 expired lease: a drainer whose lease expired loses its finish; the second drainer's sent result stands.
// O6 stale: rows for older revisions are stale once the channel moved again; only the current row is sent.
// An expired lease after the eighth attempt is failed, never sent. Sends are counted by a fake transport (the drain's
// only network seam); lease expiry is set by moving lockedUntil into the past, not by a clock. Pauses use the gates.
// ---------------------------------------------------------------------------------------------

type DrainHooks = { afterCandidates?: () => Promise<void> };

/** Drain dependencies on the real handle. `afterCandidates` pauses one drainer between its candidate read and its claim. */
function drainDepsFor(db: StudioDb, send: OutboxSend, hooks: DrainHooks = {}, claimToken?: string): OutboxDrainDeps {
  const real = getOutboxDrainDb(db);
  const drainDb: OutboxDrainDb = hooks.afterCandidates
    ? {
        ...real,
        findCandidates: async (limit: number) => {
          const rows = await real.findCandidates(limit);
          await hooks.afterCandidates?.();
          return rows;
        },
      }
    : real;
  const deps: OutboxDrainDeps = { drainDb, env: WEBHOOK_ENV, send, log: () => undefined };
  // A fixed token names the claim in the rows (O5); otherwise each claim gets a fresh one.
  return claimToken === undefined ? deps : { ...deps, newClaimToken: () => claimToken };
}

/**
 * A project with an enabled webhook and one published release, so its channel has one pending Outbox row. Returns the
 * ids the rows need: the project, the draft (to publish again) and the first release.
 */
async function seedWebhookedRelease(db: StudioDb, prisma: IntegrationPrismaClient, key: string) {
  const projectId = await seedProject(prisma, key);
  const draftId = await seedDraft(prisma, key, DOC_A, 1);
  await putWebhookConfig(webhookCtx(db, new Date()), key, { url: WEBHOOK_URL });
  const first = await publishRelease(publishCtx(db), { idempotencyKey: randomUUID(), draftSetChecksum: await currentChecksum(db), notes: null });
  return { projectId, draftId, firstId: first.id };
}

outboxRow('S6 P9 O4: two drainers read the same candidates; the one that claims second sends nothing', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p9-o4');
  const { projectId } = await seedWebhookedRelease(db, prisma, key);
  const rows = await prisma.outbox.findMany({ where: { projectId }, select: { id: true, status: true } });
  assert.equal(rows.length, 1, 'the publish queued one row for the one channel');
  assert.equal(rows[0]?.status, 'pending');
  const rowId = rows[0]?.id ?? '';

  const paused = gate();
  const release = gate();
  const sentByFirst: WebhookRequest[] = [];
  const sentBySecond: WebhookRequest[] = [];
  const first = settle(
    runOutboxDrain(
      drainDepsFor(
        db,
        async (request) => {
          sentByFirst.push(request);
          return { ok: true, status: 200 };
        },
        {
          afterCandidates: async () => {
            paused.open();
            await release.wait;
          },
        },
      ),
    ),
  );
  await untilPaused(paused, first);
  let winner: Awaited<ReturnType<typeof runOutboxDrain>>;
  try {
    winner = await runOutboxDrain(
      drainDepsFor(db, async (request) => {
        sentBySecond.push(request);
        return { ok: true, status: 200 };
      }),
    );
  } finally {
    release.open();
  }
  const loser = await first;
  assert.equal(winner.sent, 1, 'the second drainer claims the row and sends it');
  assert.equal(loser.ok, true, `the first drainer finishes: ${failureOf(loser)}`);
  if (!loser.ok) return;
  assert.equal(loser.value.claimed, 0, 'the first drainer finds its claim gone');
  assert.equal(sentByFirst.length, 0, 'the first drainer never sends');
  assert.equal(sentBySecond.length, 1, 'exactly one send for the row');
  assert.deepEqual(await prisma.outbox.findUnique({ where: { id: rowId }, select: { status: true, attempts: true } }), { status: 'sent', attempts: 1 });
});

outboxRow('S6 P9 O5: a drainer whose lease expired finishes while the second drainer holds the claim; its finish changes nothing',async ({ db, prisma, newKey }) => {
  const key = newKey('s6p9-o5');
  const { projectId } = await seedWebhookedRelease(db, prisma, key);
  const rowId = (await prisma.outbox.findFirst({ where: { projectId }, select: { id: true } }))?.id ?? '';
  assert.notEqual(rowId, '', 'the publish queued the row');

  // The first drainer claims with token A and pauses inside its send, holding the claim.
  const pausedA = gate();
  const releaseA = gate();
  let sendsFromFirst = 0;
  const first = settle(
    runOutboxDrain(
      drainDepsFor(
        db,
        async () => {
          sendsFromFirst += 1;
          pausedA.open();
          await releaseA.wait;
          return { ok: false, code: 'http_500' };
        },
        {},
        'token-s6p9-a',
      ),
    ),
  );
  await untilPaused(pausedA, first);

  // The lease passes (lockedUntil moves into the past; the test sets no clock). The second drainer takes the row with
  // token B and pauses inside its own send, so it still holds the claim when the first drainer finishes.
  await prisma.outbox.update({ where: { id: rowId }, data: { lockedUntil: new Date(Date.now() - 60_000) } });
  const pausedB = gate();
  const releaseB = gate();
  let sendsFromSecond = 0;
  const second = settle(
    runOutboxDrain(
      drainDepsFor(
        db,
        async () => {
          sendsFromSecond += 1;
          pausedB.open();
          await releaseB.wait;
          return { ok: true, status: 200 };
        },
        {},
        'token-s6p9-b',
      ),
    ),
  );
  try {
    await untilPaused(pausedB, second);
    // The first drainer's failure now finishes while B holds the row: its guarded finish must change nothing.
    releaseA.open();
    const loser = await first;
    assert.equal(loser.ok, true, `the first drainer finishes: ${failureOf(loser)}`);
    const held = await prisma.outbox.findUnique({
      where: { id: rowId },
      select: { status: true, attempts: true, claimToken: true, lastError: true },
    });
    assert.deepEqual(
      held,
      { status: 'sending', attempts: 2, claimToken: 'token-s6p9-b', lastError: null },
      'the lost claim wrote nothing: the row is still the second drainer\'s',
    );
  } finally {
    releaseB.open();
  }
  const winner = await second;
  assert.equal(winner.ok, true, `the second drainer finishes: ${failureOf(winner)}`);
  if (!winner.ok) return;
  assert.equal(winner.value.sent, 1, 'the second drainer takes the expired lease and sends');
  assert.equal(sendsFromFirst, 1);
  assert.equal(sendsFromSecond, 1);
  const stored = await prisma.outbox.findUnique({ where: { id: rowId }, select: { status: true, attempts: true, claimToken: true, lastError: true, sentAt: true } });
  assert.equal(stored?.status, 'sent', 'the second drainer\'s result stands');
  assert.equal(stored?.attempts, 2, 'the attempts are the two claims');
  assert.equal(stored?.claimToken, null);
  assert.equal(stored?.lastError, null, 'no failure code was written by the lost claim');
  assert.notEqual(stored?.sentAt, null);
});

outboxRow('S6 P9 O6: rows for older revisions are stale once the channel moved again; only the current row is sent', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p9-o6');
  const { projectId, draftId, firstId } = await seedWebhookedRelease(db, prisma, key);
  // A second release queues a row for it; a manual move back to the first release queues a third row.
  await prisma.draft.update({ where: { id: draftId }, data: { doc: DOC_B as never, checksum: 's6p9-o6-b', revision: 2 } });
  await publishRelease(publishCtx(db), { idempotencyKey: randomUUID(), draftSetChecksum: await currentChecksum(db), notes: null });
  const before = await prisma.channel.findFirst({ where: { projectId, name: 'production' }, select: { revision: true } });
  assert.ok(before, 'the channel exists');
  await moveChannel(ctxFor(db), key, 'production', { toReleaseId: firstId, reason: 'manual', expectedRevision: before.revision });
  const current = await prisma.channel.findFirst({ where: { projectId, name: 'production' }, select: { revision: true } });
  assert.ok(current);
  assert.equal(await prisma.outbox.count({ where: { projectId, status: 'pending' } }), 3, 'three rows are pending before the drain');

  const sent: WebhookRequest[] = [];
  const report = await runOutboxDrain(
    drainDepsFor(db, async (request) => {
      sent.push(request);
      return { ok: true, status: 200 };
    }),
  );

  assert.equal(report.sent, 1, 'only the current revision is sent');
  assert.equal(report.stale, 2, 'the two older rows are stale');
  assert.equal(sent.length, 1, 'one send for the project');
  assert.equal(await prisma.outbox.count({ where: { projectId, status: 'stale' } }), 2);
  const sentRows = await prisma.outbox.findMany({ where: { projectId, status: 'sent' }, select: { channelRevision: true } });
  assert.deepEqual(sentRows.map((row) => row.channelRevision), [current.revision], 'the sent row is the channel\'s current revision');
});

outboxRow('S6 P9: an expired lease after the eighth attempt is failed, and nothing is sent', async ({ db, prisma, newKey }) => {
  const key = newKey('s6p9-exp');
  const { projectId } = await seedWebhookedRelease(db, prisma, key);
  const rowId = (await prisma.outbox.findFirst({ where: { projectId }, select: { id: true } }))?.id ?? '';
  // The eighth attempt claimed the row and its drainer died: the lease is past.
  await prisma.outbox.update({
    where: { id: rowId },
    data: { status: 'sending', attempts: 8, claimToken: 'token-expired-s6p9', lockedUntil: new Date(Date.now() - 60_000) },
  });

  const sent: WebhookRequest[] = [];
  const report = await runOutboxDrain(
    drainDepsFor(db, async (request) => {
      sent.push(request);
      return { ok: true, status: 200 };
    }),
  );

  assert.equal(report.claimed, 0, 'an exhausted row is never claimed again');
  assert.equal(sent.length, 0, 'nothing is sent for it');
  assert.deepEqual(
    await prisma.outbox.findUnique({ where: { id: rowId }, select: { status: true, lastError: true, claimToken: true } }),
    { status: 'failed', lastError: 'lease_expired', claimToken: null },
  );
});
