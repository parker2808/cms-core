import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { canonicalStringify, type TokenSetDoc } from '@parker2808/cms-core/release';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import { createDb } from '../src/server/db/index.ts';
import { assertExactDatabaseUrl } from '../src/server/db/studio-db-target.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { addChannel } from '../src/server/projects/channel-crud.ts';
import { createProject, type ServiceCtx } from '../src/server/projects/create-project.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { archiveProject } from '../src/server/projects/update-project.ts';
import { type PublishCtx, publishRelease, type PublishResult } from '../src/server/releases/publish.ts';
import { draftSetChecksum, hashCanonical } from '../src/server/releases/release-doc.ts';
import { plainReleaseReader, readReleaseSnapshot } from '../src/server/releases/release-snapshot.ts';
import { saveTokens, type TokenSaveTarget } from '../src/server/tokens/save-tokens.ts';
import type { IntegrationPrismaClient } from './studio-integration-db-access.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';

// S5 P8 (design R1.5, R2.2, R2.4): real-TiDB race rows for the publish service (S5 P7, #203).
// A paused holder keeps its transaction open at a named point; the second transaction must show up in
// information_schema.DATA_LOCK_WAITS on the table it is meant to wait on. If it settles first, the row fails.
// Holders are released in finally. No fixed sleeps decide the order.

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const TIMEOUT_MS = 180_000;
const TX_OPTIONS = { maxWait: 5000, timeout: 30_000 };
const WAIT_POLL_MS = 20;
const WAIT_LIMIT_MS = 30_000;

const OWNER: AuthenticatedActor = { memberId: 'm-s5p8-owner', role: 'owner', projects: {} };
const releases = releasePort;

// Doc values chosen to pass the blocking checks: spacing only, so no colour contrast applies.
const DOC_A: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.5 } } } };
const DOC_B: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.75 } } } };
const DOC_SHARED_OLD: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.25 } } } };
const DOC_SHARED_NEW: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.3 } } } };

function uniqueKey(prefix: string): string {
  return `${prefix}-${randomBytes(6).toString('hex')}`;
}

function ctxFor(db: StudioDb, actor: AuthenticatedActor = OWNER): ServiceCtx {
  return { db, actor, requestId: 'req-s5p8', clientIp: null, releases };
}

function publishCtx(db: StudioDb): PublishCtx {
  return { db, actor: OWNER, requestId: 'req-s5p8', clientIp: null, now: () => new Date() };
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

// Every gate made by the current row. publishRow opens them in finally, so a failed setup never leaves a
// holder paused with its locks held (its cleanup would wait on those locks).
const activeGates: Gate[] = [];

// Waits for a holder to reach its pause. If the holder finished first (for example it failed), the row fails
// now with that outcome instead of hanging on a gate that will never open.
async function untilPaused(paused: Gate, holder: Promise<Outcome<unknown>>): Promise<void> {
  const early = await Promise.race([paused.wait.then(() => null), holder]);
  if (early !== null) {
    assert.fail(`the holder finished before its pause point: ${early.ok ? 'returned' : String(early.error)}`);
  }
}

const REQUIRED_DATABASE = 'studio_gate_chain';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Refuses unless the URL names a loopback host and the CI database (studio_gate_chain). The publish rows
 * delete every release, head and token draft, so a URL that is not the disposable CI database must never reach
 * a connection. The message never includes the URL.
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
  // The adapter receives the raw string and applies every query parameter over the host, port and database
  // of the URL, so the guard checks the raw string: no fragment, and no parameter other than sslaccept.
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
test('S5 P8 guard: only a loopback studio_gate_chain URL passes, and a refusal never echoes the URL', () => {
  assert.doesNotThrow(() => assertDisposableTidbUrl('mysql://root@localhost:4000/studio_gate_chain'));
  assert.doesNotThrow(() => assertDisposableTidbUrl('mysql://root@127.0.0.1:4000/studio_gate_chain?sslaccept=strict'));
  assert.doesNotThrow(() => assertDisposableTidbUrl('mysql://root@[::1]:4000/studio_gate_chain'));
  assert.doesNotThrow(() => assertDisposableTidbUrl('mysql://root@localhost:4000/studio_gate_chain?sslaccept=strict'));
  const refused = [
    'mysql://root@db.example.com:4000/studio_gate_chain',
    'mysql://root@localhost:4000/studio_gate',
    'mysql://root@localhost:4000/',
    'not a url',
    'mysql://root@localhost:4000/studio_gate_chain?database=other_db',
    'mysql://root@localhost:4000/studio_gate_chain?port=3307',
    'mysql://root@localhost:4000/studio_gate_chain?host=db.example.com',
    'mysql://root@localhost:4000/studio_gate_chain?sslaccept=strict&socketPath=/tmp/x.sock',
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

type Pause = () => Promise<void>;

/**
 * Hooks for named points of a publish-family transaction. Each pause runs after the named call returned,
 * so the locks it took are held while the holder waits on its gate.
 */
type PublishHooks = {
  /** After lockReleaseHead returned: the head row is locked. */
  afterHead?: Pause;
  /** After lockAllDrafts returned: all draft rows are locked. */
  afterDraftLocks?: Pause;
  /** After release.create returned: the new release id and seq are known. */
  afterReleaseCreate?: (created: { id: string }) => Promise<void>;
  /** After releaseProjectChecksum.createMany: the last insert before the head write. */
  afterChecksumRows?: Pause;
  /** After advanceReleaseHead: every write is done, the transaction has not committed. */
  beforeCommit?: Pause;
  /** Every audit insert throws, so the whole transaction must roll back. */
  failAudit?: boolean;
};

function hookTx(tx: StudioTx, hooks: PublishHooks): StudioTx {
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
  if (hooks.afterDraftLocks) {
    const pause = hooks.afterDraftLocks;
    const original = tx.lockAllDrafts.bind(tx);
    overrides.lockAllDrafts = async () => {
      const drafts = await original();
      await pause();
      return drafts;
    };
  }
  if (hooks.afterReleaseCreate) {
    const pause = hooks.afterReleaseCreate;
    overrides.release = overlay(tx.release, {
      create: async (args: unknown) => {
        const created = await tx.release.create(args as never);
        await pause(created);
        return created;
      },
    });
  }
  if (hooks.afterChecksumRows) {
    const pause = hooks.afterChecksumRows;
    overrides.releaseProjectChecksum = overlay(tx.releaseProjectChecksum, {
      createMany: async (args: unknown) => {
        const result = await tx.releaseProjectChecksum.createMany(args as never);
        await pause();
        return result;
      },
    });
  }
  if (hooks.beforeCommit) {
    const pause = hooks.beforeCommit;
    const original = tx.advanceReleaseHead.bind(tx);
    overrides.advanceReleaseHead = async (releaseId: string, seq: number) => {
      await original(releaseId, seq);
      await pause();
    };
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
function withPublishHooks(db: StudioDb, hooks: PublishHooks): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options: unknown,
  ) => Promise<unknown>;
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options: unknown) =>
      transaction((tx) => fn(hookTx(tx, hooks)), options),
  });
}

/**
 * Resolves 'blocked' once TiDB reports `table` in DATA_LOCK_WAITS, or 'settled' if the work finished first.
 * The table is read from KEY_INFO (JSON, documented in TiDB 8.5 as db_name / table_name). Settling first
 * means the second transaction never waited on the lock the row is about, so the caller fails the row.
 */
async function expectBlocked(
  prisma: IntegrationPrismaClient,
  work: Promise<unknown>,
  table: string,
): Promise<'blocked' | 'settled'> {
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
 * Global release state is reset before each row: this suite runs in its own disposable database (CI:
 * studio_gate_chain, reset by reset-tidb-database.mjs), and the publish snapshot reads every project and
 * draft, so a leftover release or draft from another row would change the expected checksum.
 */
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

async function seedProject(
  prisma: IntegrationPrismaClient,
  key: string,
  channels: Array<{ name: string; policy: 'latest' | 'pinned' }>,
): Promise<string> {
  const project = await prisma.project.create({
    data: { key, name: 'S5 P8 project', imageHosts: [], packageVersion: '0.2.0' },
  });
  for (const channel of channels) {
    await prisma.channel.create({ data: { projectId: project.id, name: channel.name, policy: channel.policy } });
  }
  return project.id;
}

async function seedDraft(prisma: IntegrationPrismaClient, scope: string, doc: TokenSetDoc, revision: number): Promise<string> {
  const row = await prisma.draft.create({
    data: {
      kind: 'tokens',
      scope,
      key: 'default',
      doc: doc as never,
      checksum: 's5p8-seed',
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
  return prisma.release.findMany({
    where: { idempotencyKey },
    select: { id: true, seq: true, itemCount: true, notes: true },
  });
}

/** Runs one row on a fresh handle, with clean release state and a deterministic head, then drops its keys. */
function publishRow(name: string, body: (run: { db: StudioDb; prisma: IntegrationPrismaClient; newKey: (p: string) => string }) => Promise<void>): void {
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
// R1: two publishes with the same key and body. The second waits on the head, then replays the first.
// ---------------------------------------------------------------------------------------------

publishRow('S5 P8 R1: a same-key publish waits on the head and replays the first release (one release, both ids equal)', async ({ db, prisma, newKey }) => {
  const key = newKey('s5p8-r1');
  await seedProject(prisma, key, [{ name: 'production', policy: 'latest' }]);
  await seedDraft(prisma, key, DOC_A, 1);
  const checksum = await currentChecksum(db);
  const idempotencyKey = randomUUID();
  const body = { idempotencyKey, draftSetChecksum: checksum, notes: null };

  const paused = gate();
  const release = gate();
  const holder = withPublishHooks(db, {
    beforeCommit: async () => {
      paused.open();
      await release.wait;
    },
  });
  const first = settle(publishRelease(publishCtx(holder), body));
  await untilPaused(paused, first);
  const second = settle(publishRelease(publishCtx(db), body));
  try {
    assert.equal(await expectBlocked(prisma, second, 'ReleaseHead'), 'blocked', 'the replay must wait on the release head');
  } finally {
    release.open();
  }
  const a = await first;
  const b = await second;
  assert.equal(a.ok, true, `the first publish must succeed: ${a.ok ? '' : String(a.error)}`);
  assert.equal(b.ok, true, `the replay must succeed: ${b.ok ? '' : String(b.error)}`);
  if (!a.ok || !b.ok) return;
  assert.deepEqual(a.value.replayed, false);
  assert.deepEqual(b.value, { id: a.value.id, seq: a.value.seq, replayed: true });
  assert.equal((await releaseRowsFor(prisma, idempotencyKey)).length, 1, 'one release row for the key');
});

// Counts the publish's write calls (release, blob, item, checksum inserts and the head write) on one handle.
function countedDb(db: StudioDb, counter: { writes: number }): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options: unknown,
  ) => Promise<unknown>;
  const counting = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(obj, prop) {
        const value: unknown = Reflect.get(obj, prop, obj);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          counter.writes += 1;
          return value.apply(obj, args);
        };
      },
    });
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options: unknown) =>
      transaction(
        (tx) =>
          fn(
            overlay(tx, {
              release: counting(tx.release),
              itemBlob: counting(tx.itemBlob),
              releaseItem: counting(tx.releaseItem),
              releaseProjectChecksum: counting(tx.releaseProjectChecksum),
              auditLog: counting(tx.auditLog),
              channelMove: counting(tx.channelMove),
              advanceReleaseHead: async (releaseId: string, seq: number) => {
                counter.writes += 1;
                await tx.advanceReleaseHead(releaseId, seq);
              },
              moveLatestChannels: async (releaseId: string, actorId: string) => {
                counter.writes += 1;
                return tx.moveLatestChannels(releaseId, actorId);
              },
            }),
          ),
        options,
      ),
  });
}

// ---------------------------------------------------------------------------------------------
// R2: two publishes with different keys and the same checksum. The second waits on the head, then sees
// the first release, so its checksum is stale. It must issue no write.
// ---------------------------------------------------------------------------------------------

publishRow('S5 P8 R2: a different-key publish waits on the head, then is 409 stale, and writes nothing', async ({ db, prisma, newKey }) => {
  const key = newKey('s5p8-r2');
  await seedProject(prisma, key, [{ name: 'production', policy: 'latest' }]);
  await seedDraft(prisma, key, DOC_A, 1);
  const checksum = await currentChecksum(db);

  const paused = gate();
  const release = gate();
  const holder = withPublishHooks(db, {
    beforeCommit: async () => {
      paused.open();
      await release.wait;
    },
  });
  const firstKey = randomUUID();
  const secondKey = randomUUID();
  const first = settle(publishRelease(publishCtx(holder), { idempotencyKey: firstKey, draftSetChecksum: checksum }));
  await untilPaused(paused, first);
  const counter = { writes: 0 };
  const second = settle(
    publishRelease(publishCtx(countedDb(db, counter)), { idempotencyKey: secondKey, draftSetChecksum: checksum }),
  );
  try {
    assert.equal(await expectBlocked(prisma, second, 'ReleaseHead'), 'blocked', 'the second publish must wait on the head');
  } finally {
    release.open();
  }
  const a = await first;
  const b = await second;
  assert.equal(a.ok, true, `the first publish must succeed: ${a.ok ? '' : String(a.error)}`);
  if (b.ok) assert.fail(`the second publish must not succeed: ${JSON.stringify(b.value)}`);
  assert.ok(b.error instanceof Error);
  assert.equal((b.error as { code?: unknown }).code, 'CONFLICT', 'second publish: CONFLICT');
  assert.equal((b.error as { reason?: unknown }).reason, 'stale', 'second publish: reason stale');
  assert.equal(counter.writes, 0, 'the stale publish must issue no release, blob, item, checksum or head write');
  assert.equal((await headState(prisma)).seq, 1, 'the head stays at the first release');
  assert.equal((await releaseRowsFor(prisma, secondKey)).length, 0, 'no release row for the stale key');
});

// ---------------------------------------------------------------------------------------------
// R3 and R4: a shared draft save and a publish. The shared draft is the subject: the save is the real
// service, paused after its write (so it holds the draft row lock), or publish is paused after it locks
// the drafts. Either way the other waits on Draft. Precondition: the shared draft row exists.
// ---------------------------------------------------------------------------------------------

function sharedTarget(): TokenSaveTarget {
  return { scope: 'shared' };
}

function saveCtx(db: StudioDb): ServiceCtx {
  return { db, actor: OWNER, requestId: 'req-s5p8-save', clientIp: null, releases };
}

// Pauses a token save after its draft write: the save holds the draft row lock while it waits.
function withSavePause(db: StudioDb, pause: () => Promise<void>): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options: unknown,
  ) => Promise<unknown>;
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options: unknown) =>
      transaction(
        (tx) =>
          fn(
            overlay(tx, {
              draft: overlay(tx.draft, {
                updateMany: async (args: unknown) => {
                  const result = await tx.draft.updateMany(args as never);
                  await pause();
                  return result;
                },
              }),
            }),
          ),
        options,
      ),
  });
}

publishRow('S5 P8 R3: a shared save holds the draft lock, the publish waits on Draft, and the publish is 409 stale after the save', async ({ db, prisma }) => {
  await seedDraft(prisma, 'shared', DOC_SHARED_OLD, 1);
  const checksumBeforeSave = await currentChecksum(db);

  const paused = gate();
  const release = gate();
  const saver = withSavePause(db, async () => {
    paused.open();
    await release.wait;
  });
  const save = settle(saveTokens(saveCtx(saver), sharedTarget(), { expectedRevision: 1, doc: DOC_SHARED_NEW }));
  await untilPaused(paused, save);
  const publish = settle(
    publishRelease(publishCtx(db), { idempotencyKey: randomUUID(), draftSetChecksum: checksumBeforeSave }),
  );
  try {
    assert.equal(await expectBlocked(prisma, publish, 'Draft'), 'blocked', 'the publish must wait on the shared draft lock');
  } finally {
    release.open();
  }
  const s = await save;
  const p = await publish;
  assert.equal(s.ok, true, `the save must succeed: ${s.ok ? '' : String(s.error)}`);
  if (p.ok) assert.fail(`the publish built on the pre-save checksum must not succeed: ${JSON.stringify(p.value)}`);
  assert.equal((p.error as { code?: unknown }).code, 'CONFLICT');
  assert.equal((p.error as { reason?: unknown }).reason, 'stale');
  assert.equal((await headState(prisma)).seq, 0, 'no release was written');
  const row = await prisma.draft.findUnique({
    where: { kind_scope_key: { kind: 'tokens', scope: 'shared', key: 'default' } },
    select: { revision: true },
  });
  assert.equal(row?.revision, 2, 'the save wrote revision 2');
});

publishRow('S5 P8 R4: a publish holds the drafts, the shared save waits on Draft, and the release keeps the old document', async ({ db, prisma }) => {
  await seedDraft(prisma, 'shared', DOC_SHARED_OLD, 1);
  const checksum = await currentChecksum(db);

  const paused = gate();
  const release = gate();
  const holder = withPublishHooks(db, {
    afterDraftLocks: async () => {
      paused.open();
      await release.wait;
    },
  });
  const publish = settle(publishRelease(publishCtx(holder), { idempotencyKey: randomUUID(), draftSetChecksum: checksum }));
  await untilPaused(paused, publish);
  const save = settle(saveTokens(saveCtx(db), sharedTarget(), { expectedRevision: 1, doc: DOC_SHARED_NEW }));
  try {
    assert.equal(await expectBlocked(prisma, save, 'Draft'), 'blocked', 'the shared save must wait on the draft lock the publish holds');
  } finally {
    release.open();
  }
  const p = await publish;
  const s = await save;
  assert.equal(p.ok, true, `the publish must succeed: ${p.ok ? '' : String(p.error)}`);
  assert.equal(s.ok, true, `the save must succeed after the publish: ${s.ok ? '' : String(s.error)}`);
  if (!p.ok) return;
  const stored = await prisma.releaseItem.findFirst({
    where: { releaseId: p.value.id, scope: 'shared' },
    select: { blobChecksum: true },
  });
  assert.equal(stored?.blobChecksum, hashCanonical(DOC_SHARED_OLD), 'the release holds the pre-save document');
  const row = await prisma.draft.findUnique({
    where: { kind_scope_key: { kind: 'tokens', scope: 'shared', key: 'default' } },
    select: { revision: true },
  });
  assert.equal(row?.revision, 2, 'the save wrote revision 2 after the publish');
});

// Pauses one write of a service transaction after it returned, so the locks it took stay held.
function withAfterWrite(
  db: StudioDb,
  member: 'channel' | 'project',
  method: 'create' | 'update',
  pause: () => Promise<void>,
): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options: unknown,
  ) => Promise<unknown>;
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options: unknown) =>
      transaction((tx) => {
        const delegate = tx[member] as unknown as Record<string, (args: unknown) => Promise<unknown>>;
        const original = delegate[method] as (args: unknown) => Promise<unknown>;
        const write = async (args: unknown) => {
          const result = await original.call(delegate, args);
          await pause();
          return result;
        };
        return fn(overlay(tx, { [member]: overlay(tx[member], { [method]: write }) }));
      }, options),
  });
}

function readState(db: StudioDb) {
  return db.$transaction(async (tx) => readReleaseSnapshot(plainReleaseReader(tx)), TX_OPTIONS);
}

const MARKER_RELEASE = 'marker-release-s5p8';

// Plain reads inside a publish-shaped transaction keep the start snapshot; the locking read sees the commit.
publishRow('S5 P8 R-a: a plain head read keeps the transaction start snapshot; the locking read sees the committed head', async ({ db, prisma }) => {
  const seen = await db.$transaction(async (tx) => {
    const before = await tx.readReleaseHead();
    // Autocommit write on its own connection, after the snapshot was pinned. It holds no lock afterwards.
    await prisma.$executeRaw`UPDATE \`ReleaseHead\` SET \`releaseId\` = ${MARKER_RELEASE}, \`seq\` = 1 WHERE \`id\` = 'head'`;
    const plain = await tx.readReleaseHead();
    const locked = await tx.lockReleaseHead();
    return { before, plain, locked };
  }, TX_OPTIONS);
  assert.deepEqual(seen.before, { releaseId: null, seq: 0 });
  assert.deepEqual(seen.plain, { releaseId: null, seq: 0 }, 'a plain read sees the start snapshot');
  assert.deepEqual(seen.locked, { releaseId: MARKER_RELEASE, seq: 1 }, 'the locking read sees the committed head');
});

// R2.2 (replaces the R1.5 row): B's checksum is computed for the state after A commits. Its previous items
// must come from A's release (a locking read), or its change set would list d1 again and answer 409.
publishRow('S5 P8 R5: a publish that began before another publish committed builds on that release (items d1 and d2, moves null, A, B)', async ({ db, prisma, newKey }) => {
  const key = newKey('s5p8-r5');
  await seedProject(prisma, key, [{ name: 'production', policy: 'latest' }]);
  await seedDraft(prisma, key, DOC_A, 1);
  const pre = await readState(db);

  const paused = gate();
  const release = gate();
  let aId = '';
  const holder = withPublishHooks(db, {
    afterReleaseCreate: async (created) => {
      aId = created.id;
    },
    afterChecksumRows: async () => {
      paused.open();
      await release.wait;
    },
  });
  const a = settle(publishRelease(publishCtx(holder), { idempotencyKey: randomUUID(), draftSetChecksum: pre.draftSetChecksum }));
  let b!: Promise<Outcome<PublishResult>>;
  try {
    await untilPaused(paused, a);
    // A holds its locks and has not committed. d2 is a first shared draft row; the insert blocks on nothing.
    const d2 = await seedDraft(prisma, 'shared', DOC_SHARED_OLD, 1);
    // B's expected checksum: baseSeq is A's seq (1), the only change is d2, and every latest channel is on A.
    const expected = draftSetChecksum({
      baseSeq: 1,
      checksumDrafts: [[d2, 1]],
      channels: pre.channels.map((channel) => ({ ...channel, releaseId: aId })),
    });
    b = settle(publishRelease(publishCtx(db), { idempotencyKey: randomUUID(), draftSetChecksum: expected }));
    assert.equal(await expectBlocked(prisma, b, 'ReleaseHead'), 'blocked', 'B must wait on the release head');
  } finally {
    release.open();
  }
  const ra = await a;
  const rb = await b;
  assert.equal(ra.ok, true, `A must publish: ${ra.ok ? '' : String(ra.error)}`);
  assert.equal(rb.ok, true, `B must publish on A's state: ${rb.ok ? '' : String(rb.error)}`);
  if (!ra.ok || !rb.ok) return;
  assert.equal(ra.value.id, aId);
  assert.equal(rb.value.seq, 2);
  const items = await prisma.releaseItem.findMany({
    where: { releaseId: rb.value.id },
    select: { scope: true },
  });
  assert.deepEqual(items.map((item) => item.scope).sort(), [key, 'shared'].sort(), 'B holds d1 and d2');
  const moves = await prisma.channelMove.findMany({
    where: { projectKey: key, channelName: 'production' },
    select: { fromRelease: true, toRelease: true },
  });
  assert.equal(moves.length, 2, 'two history rows for the channel');
  assert.ok(moves.some((move) => move.fromRelease === null && move.toRelease === aId), 'null to A');
  assert.ok(moves.some((move) => move.fromRelease === aId && move.toRelease === rb.value.id), 'A to B');
});

// R6a: an add channel holds the head while paused. The publish's expected checksum includes the new channel
// with the head it copies (none yet). After the add commits, the publish's locking read sees that channel.
publishRow('S5 P8 R6a: an add-channel paused before commit makes the publish wait on the head; the new channel, its revision and its history agree on the release', async ({ db, prisma, newKey }) => {
  const key = newKey('s5p8-r6a');
  await seedProject(prisma, key, [{ name: 'production', policy: 'latest' }]);
  await seedDraft(prisma, key, DOC_A, 1);
  const pre = await readState(db);

  const paused = gate();
  const release = gate();
  const adder = withAfterWrite(db, 'channel', 'create', async () => {
    paused.open();
    await release.wait;
  });
  const add = settle(addChannel(ctxFor(adder), key, { name: 'lane-one', policy: 'latest' }));
  await untilPaused(paused, add);
  const expected = draftSetChecksum({
    baseSeq: 0,
    checksumDrafts: pre.snapshot.checksumDrafts,
    channels: [...pre.channels, { projectKey: key, channelName: 'lane-one', releaseId: null }],
  });
  const publish = settle(publishRelease(publishCtx(db), { idempotencyKey: randomUUID(), draftSetChecksum: expected }));
  try {
    assert.equal(await expectBlocked(prisma, publish, 'ReleaseHead'), 'blocked', 'the publish must wait on the head');
  } finally {
    release.open();
  }
  const a = await add;
  const p = await publish;
  assert.equal(a.ok, true, `the add must succeed: ${a.ok ? '' : String(a.error)}`);
  assert.equal(p.ok, true, `the publish must succeed: ${p.ok ? '' : String(p.error)}`);
  if (!p.ok) return;
  const channel = await prisma.channel.findFirst({
    where: { project: { key }, name: 'lane-one' },
    select: { releaseId: true, revision: true },
  });
  assert.equal(channel?.releaseId, p.value.id, 'the new channel points at the publish');
  assert.equal(channel?.revision, 2, 'the publish move advanced the revision');
  const moves = await prisma.channelMove.findMany({
    where: { projectKey: key, channelName: 'lane-one', toRelease: p.value.id },
    select: { fromRelease: true, reason: true },
  });
  assert.equal(moves.length, 1, 'one history row for the publish move');
  assert.equal(moves[0]?.fromRelease, null);
  assert.equal(moves[0]?.reason, 'publish');
});

// R6b: empty database, no head row. A create project creates the head row, then pauses before commit. The
// first publish must wait on the head row (ReleaseHead), not on a project. Afterwards head is seq 1.
publishRow('S5 P8 R6b: a create project creates the head first; the first publish waits on it; head at seq 1, the new production moved, checksum rows for the project and shared', async ({ db, prisma, newKey }) => {
  const key = newKey('s5p8-r6b');
  await prisma.$executeRaw`DELETE FROM \`ReleaseHead\` WHERE \`id\` = 'head'`;
  await seedDraft(prisma, 'shared', DOC_SHARED_OLD, 1);
  const pre = await readState(db);

  const paused = gate();
  const release = gate();
  const creator = withAfterWrite(db, 'project', 'create', async () => {
    paused.open();
    await release.wait;
  });
  const create = settle(createProject(ctxFor(creator), { key, name: 'S5 P8 R6b' }));
  await untilPaused(paused, create);
  const expected = draftSetChecksum({
    baseSeq: 0,
    checksumDrafts: pre.snapshot.checksumDrafts,
    channels: [...pre.channels, { projectKey: key, channelName: 'production', releaseId: null }],
  });
  const publish = settle(publishRelease(publishCtx(db), { idempotencyKey: randomUUID(), draftSetChecksum: expected }));
  try {
    assert.equal(await expectBlocked(prisma, publish, 'ReleaseHead'), 'blocked', 'the publish must wait on the head row');
  } finally {
    release.open();
  }
  const c = await create;
  const p = await publish;
  assert.equal(c.ok, true, `the create must succeed: ${c.ok ? '' : String(c.error)}`);
  assert.equal(p.ok, true, `the publish must succeed: ${p.ok ? '' : String(p.error)}`);
  if (!p.ok) return;
  assert.deepEqual(await headState(prisma), { releaseId: p.value.id, seq: 1 });
  const channel = await prisma.channel.findFirst({
    where: { project: { key }, name: 'production' },
    select: { releaseId: true },
  });
  assert.equal(channel?.releaseId, p.value.id, 'the new production channel moved to the release');
  const checksumRows = await prisma.releaseProjectChecksum.findMany({
    where: { releaseId: p.value.id, projectKey: { in: [key, 'shared'] } },
    select: { projectKey: true },
  });
  assert.deepEqual(checksumRows.map((row) => row.projectKey).sort(), [key, 'shared'].sort());
});

// R6d: a publish paused before commit holds the head. An add channel, then (second row) a create project,
// must wait on ReleaseHead. Once the publish commits, the new latest pointer is the published release.
publishRow('S5 P8 R6d: an add-channel waits on a publish paused before commit; its new latest channel points at the published release', async ({ db, prisma, newKey }) => {
  const key = newKey('s5p8-r6d');
  await seedProject(prisma, key, [{ name: 'production', policy: 'latest' }]);
  await seedDraft(prisma, key, DOC_A, 1);
  const pre = await readState(db);

  const paused = gate();
  const release = gate();
  const holder = withPublishHooks(db, {
    beforeCommit: async () => {
      paused.open();
      await release.wait;
    },
  });
  const publish = settle(publishRelease(publishCtx(holder), { idempotencyKey: randomUUID(), draftSetChecksum: pre.draftSetChecksum }));
  await untilPaused(paused, publish);
  const add = settle(addChannel(ctxFor(db), key, { name: 'lane-d', policy: 'latest' }));
  try {
    assert.equal(await expectBlocked(prisma, add, 'ReleaseHead'), 'blocked', 'the add must wait on the head');
  } finally {
    release.open();
  }
  const p = await publish;
  const a = await add;
  assert.equal(p.ok, true, `the publish must succeed: ${p.ok ? '' : String(p.error)}`);
  assert.equal(a.ok, true, `the add must succeed: ${a.ok ? '' : String(a.error)}`);
  if (!p.ok) return;
  const channel = await prisma.channel.findFirst({
    where: { project: { key }, name: 'lane-d' },
    select: { releaseId: true },
  });
  assert.equal(channel?.releaseId, p.value.id, 'the new latest channel points at the published release');
});

publishRow('S5 P8 R6d (create project case): a create project waits on a publish paused before commit; its production points at the published release', async ({ db, prisma, newKey }) => {
  const key = newKey('s5p8-r6d-p');
  const seeded = newKey('s5p8-r6d-s');
  await seedProject(prisma, seeded, [{ name: 'production', policy: 'latest' }]);
  await seedDraft(prisma, seeded, DOC_A, 1);
  const pre = await readState(db);

  const paused = gate();
  const release = gate();
  const holder = withPublishHooks(db, {
    beforeCommit: async () => {
      paused.open();
      await release.wait;
    },
  });
  const publish = settle(publishRelease(publishCtx(holder), { idempotencyKey: randomUUID(), draftSetChecksum: pre.draftSetChecksum }));
  await untilPaused(paused, publish);
  const create = settle(createProject(ctxFor(db), { key, name: 'S5 P8 R6d create' }));
  try {
    assert.equal(await expectBlocked(prisma, create, 'ReleaseHead'), 'blocked', 'the create must wait on the head');
  } finally {
    release.open();
  }
  const p = await publish;
  const c = await create;
  assert.equal(p.ok, true, `the publish must succeed: ${p.ok ? '' : String(p.error)}`);
  assert.equal(c.ok, true, `the create must succeed: ${c.ok ? '' : String(c.error)}`);
  if (!p.ok) return;
  const channel = await prisma.channel.findFirst({
    where: { project: { key }, name: 'production' },
    select: { releaseId: true },
  });
  assert.equal(channel?.releaseId, p.value.id, 'the new production points at the published release');
});

// R8: an archive of P holds P's row while paused. The publish waits on Project, then reads P as archived:
// P is not moved, its items are carried from the previous release, and it keeps a checksum row.
publishRow('S5 P8 R8: archive first: the publish waits on Project; the archived project is not moved and its items are carried from the previous release', async ({ db, prisma, newKey }) => {
  const kp = newKey('s5p8-r8p');
  const kq = newKey('s5p8-r8q');
  await seedProject(prisma, kp, [{ name: 'production', policy: 'latest' }]);
  await seedProject(prisma, kq, [{ name: 'production', policy: 'latest' }]);
  const dP = await seedDraft(prisma, kp, DOC_A, 1);
  await seedDraft(prisma, kq, DOC_A, 1);
  const first = await publishRelease(publishCtx(db), { idempotencyKey: randomUUID(), draftSetChecksum: (await readState(db)).draftSetChecksum });
  await saveTokens(saveCtx(db), { scope: 'project', key: kp }, { expectedRevision: 1, doc: DOC_B });
  await saveTokens(saveCtx(db), { scope: 'project', key: kq }, { expectedRevision: 1, doc: DOC_B });
  const pre = await readState(db);

  const paused = gate();
  const release = gate();
  const archiver = withAfterWrite(db, 'project', 'update', async () => {
    paused.open();
    await release.wait;
  });
  const archive = settle(archiveProject(ctxFor(archiver), kp, kp));
  await untilPaused(paused, archive);
  // The archived project's draft is ignored (its scope is carried), and its channels leave the latest set.
  const expected = draftSetChecksum({
    baseSeq: 1,
    checksumDrafts: pre.snapshot.checksumDrafts.filter(([id]) => id !== dP),
    channels: pre.channels.filter((channel) => channel.projectKey !== kp),
  });
  const publish = settle(publishRelease(publishCtx(db), { idempotencyKey: randomUUID(), draftSetChecksum: expected }));
  try {
    assert.equal(await expectBlocked(prisma, publish, 'Project'), 'blocked', 'the publish must wait on the project row');
  } finally {
    release.open();
  }
  const ar = await archive;
  const p = await publish;
  assert.equal(ar.ok, true, `the archive must succeed: ${ar.ok ? '' : String(ar.error)}`);
  assert.equal(p.ok, true, `the publish must succeed: ${p.ok ? '' : String(p.error)}`);
  if (!p.ok) return;
  assert.equal(p.value.seq, 2);
  const channelP = await prisma.channel.findFirst({
    where: { project: { key: kp }, name: 'production' },
    select: { releaseId: true },
  });
  assert.equal(channelP?.releaseId, first.id, 'the archived project is not moved');
  const itemP = await prisma.releaseItem.findFirst({
    where: { releaseId: p.value.id, scope: kp },
    select: { blobChecksum: true },
  });
  assert.equal(itemP?.blobChecksum, hashCanonical(DOC_A), "the archived project's item is carried from the previous release");
  const checksumP = await prisma.releaseProjectChecksum.count({ where: { releaseId: p.value.id, projectKey: kp } });
  assert.equal(checksumP, 1, 'the archived project keeps a checksum row');
});

// R2.4: a length of 0.1 rem is written and read back by publish (the locking read verifies every blob).
const DOC_ZERO_ONE_REM: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.1 } } } };

publishRow('S5 P8 R2.4: a 0.1 rem length publishes and reads back: the stored blob hashes to its checksum and holds the same doc', async ({ db, prisma, newKey }) => {
  const key = newKey('s5p8-r24');
  await seedProject(prisma, key, [{ name: 'production', policy: 'latest' }]);
  await seedDraft(prisma, key, DOC_ZERO_ONE_REM, 1);
  const checksum = (await readState(db)).draftSetChecksum;
  const p = await publishRelease(publishCtx(db), { idempotencyKey: randomUUID(), draftSetChecksum: checksum });
  const item = await prisma.releaseItem.findFirst({
    where: { releaseId: p.id, scope: key },
    select: { blobChecksum: true },
  });
  assert.equal(item?.blobChecksum, hashCanonical(DOC_ZERO_ONE_REM));
  const blob = await prisma.itemBlob.findUnique({ where: { checksum: hashCanonical(DOC_ZERO_ONE_REM) }, select: { doc: true } });
  assert.equal(canonicalStringify(blob?.doc as unknown as TokenSetDoc), canonicalStringify(DOC_ZERO_ONE_REM));
});

// Document for R9's 200 projects: one spacing value per project, all different.
function r9Doc(index: number): TokenSetDoc {
  return { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.1 + (index + 1) / 1000 } } } };
}

// R9: 200 items and 200 latest channels. The publish runs in one transaction; the test prints its measured
// duration, the transaction timeout it was given, and its write-call count, and asserts the call count
// does not grow with the rows (a per-row insert would issue about 400 writes).
publishRow('S5 P8 R9: 200 items and 200 latest channels publish in one transaction; duration, timeout and write count are printed', async ({ db, prisma, newKey }) => {
  const keys = Array.from({ length: 200 }, () => newKey('s5p8-r9'));
  await prisma.project.createMany({
    data: keys.map((key) => ({ key, name: 'R9 project', imageHosts: [], packageVersion: '0.2.0' })),
  });
  const projects = await prisma.project.findMany({ where: { key: { in: keys } }, select: { id: true, key: true } });
  await prisma.channel.createMany({
    data: projects.map((project) => ({ projectId: project.id, name: 'production', policy: 'latest' })),
  });
  await prisma.draft.createMany({
    data: keys.slice(0, 199).map((key, index) => ({
      kind: 'tokens',
      scope: key,
      key: 'default',
      doc: r9Doc(index) as never,
      checksum: 's5p8-r9',
      revision: 1,
      updatedById: OWNER.memberId,
    })),
  });
  await seedDraft(prisma, 'shared', DOC_ZERO_ONE_REM, 1);
  const checksum = (await readState(db)).draftSetChecksum;

  const counter = { writes: 0 };
  const inner = countedDb(db, counter);
  const innerTransaction = inner.$transaction.bind(inner) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options: unknown,
  ) => Promise<unknown>;
  const transactionOptions: Array<{ timeout: number }> = [];
  const durations: number[] = [];
  const measured = overlay(inner, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options: unknown) => {
      transactionOptions.push(options as { timeout: number });
      return innerTransaction(async (tx) => {
        const started = performance.now();
        try {
          return await fn(tx);
        } finally {
          durations.push(performance.now() - started);
        }
      }, options);
    },
  });

  const started = performance.now();
  const p = await publishRelease(publishCtx(measured), { idempotencyKey: randomUUID(), draftSetChecksum: checksum, notes: null });
  const wallMs = performance.now() - started;

  // One sizing transaction (reads only), then one publish attempt. The publish attempt is the second.
  assert.equal(transactionOptions.length, 2, 'one sizing transaction and one publish attempt');
  const timeoutMs = transactionOptions[1]?.timeout ?? 0;
  const publishMs = durations[1] ?? 0;
  const fits = publishMs < timeoutMs ? 'fits' : 'does NOT fit';
  const routeFits = wallMs < 60_000 ? 'fits' : 'does NOT fit';
  console.log(
    `S5 P8 R9: publish transaction ${publishMs.toFixed(0)} ms, transaction timeout ${timeoutMs} ms (${fits}); ` +
      `publishRelease wall ${wallMs.toFixed(0)} ms against route maxDuration 60 s (${routeFits}); ` +
      `write calls ${counter.writes} for 200 items and 200 latest channels`,
  );
  assert.equal(p.seq, 1);
  assert.ok(counter.writes <= 10, `the publish issued ${counter.writes} write calls; the bound is 10 for any row count`);
  assert.equal(await prisma.releaseItem.count({ where: { releaseId: p.id } }), 200);
  assert.equal(await prisma.channelMove.count({ where: { toRelease: p.id, reason: 'publish' } }), 200);
  const shared = await prisma.releaseItem.findFirst({
    where: { releaseId: p.id, scope: 'shared' },
    select: { blobChecksum: true },
  });
  assert.equal(shared?.blobChecksum, hashCanonical(DOC_ZERO_ONE_REM), 'the 0.1 rem item read back intact');
});

// R10: a failure after the inserts (the audit row) rolls the whole transaction back.
publishRow('S5 P8 R10: a failure after the inserts leaves no release, item, blob, checksum or move row, and the head is unchanged', async ({ db, prisma, newKey }) => {
  const key = newKey('s5p8-r10');
  await seedProject(prisma, key, [{ name: 'production', policy: 'latest' }]);
  await seedDraft(prisma, key, DOC_A, 1);
  const checksum = (await readState(db)).draftSetChecksum;
  const failing = withPublishHooks(db, { failAudit: true });
  await assert.rejects(
    publishRelease(publishCtx(failing), { idempotencyKey: randomUUID(), draftSetChecksum: checksum }),
    /audit down/,
  );
  assert.equal(await prisma.release.count(), 0, 'no release row');
  assert.equal(await prisma.releaseItem.count(), 0, 'no item row');
  assert.equal(await prisma.itemBlob.count(), 0, 'no blob row');
  assert.equal(await prisma.releaseProjectChecksum.count(), 0, 'no checksum row');
  assert.equal(await prisma.channelMove.count({ where: { projectKey: key } }), 0, 'no move row for this project');
  assert.deepEqual(await headState(prisma), { releaseId: null, seq: 0 }, 'the head is unchanged');
  const channel = await prisma.channel.findFirst({
    where: { project: { key }, name: 'production' },
    select: { releaseId: true },
  });
  assert.equal(channel?.releaseId, null, 'the channel did not move');
});
