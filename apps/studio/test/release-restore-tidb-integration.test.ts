import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { TokenSetDoc } from '@parker2808/cms-core/release';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import { createDb } from '../src/server/db/index.ts';
import { assertExactDatabaseUrl } from '../src/server/db/studio-db-target.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { type PublishCtx, publishRelease } from '../src/server/releases/publish.ts';
import { plainReleaseReader, readReleaseSnapshot } from '../src/server/releases/release-snapshot.ts';
import { restoreReleaseToDrafts } from '../src/server/releases/restore-to-draft.ts';
import { saveTokens } from '../src/server/tokens/save-tokens.ts';
import type { IntegrationPrismaClient } from './studio-integration-db-access.ts';
import { integrationPrisma } from './studio-integration-prisma.ts';

// S5 P12, design rows R12 and R13 (restore vs save, restore vs publish, TiDB). The real saveTokens and the real
// publishRelease run, each paused by a hook while it holds its locks; the restore must then show up in
// information_schema.DATA_LOCK_WAITS on the table it is meant to wait on. If it settles first, the row fails.
// Holders are released in finally. No fixed sleeps decide the order. Every row resets the release state, so the
// suite runs only on the disposable CI database: the URL is refused before any connection unless it is the
// loopback studio_gate_chain database (the same guard as release-tidb-integration.test.ts).
// Real TiDB only: runs in CI through test:integration; skipped without STUDIO_TIDB_TEST_URL outside CI.

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const TIMEOUT_MS = 180_000;
const WAIT_POLL_MS = 20;
const WAIT_LIMIT_MS = 30_000;
const TX_OPTIONS = { maxWait: 5000, timeout: 30_000 };

const OWNER: AuthenticatedActor = { memberId: 'm-s5p12-owner', role: 'owner', projects: {} };

// Doc values chosen to pass the blocking checks: spacing only, so no colour contrast applies.
const DOC_A: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.5 } } } };
const DOC_B: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.75 } } } };
const DOC_SHARED_OLD: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.25 } } } };
const DOC_SHARED_NEW: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.3 } } } };

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

function uniqueKey(prefix: string): string {
  return `${prefix}-${randomBytes(6).toString('hex')}`;
}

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

const REQUIRED_DATABASE = 'studio_gate_chain';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Refuses unless the URL names a loopback host and the CI database (studio_gate_chain). The rows delete every
 * release, head and token draft, so a URL that is not the disposable CI database must never reach a connection.
 * The message never includes the URL.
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
  // The adapter applies every query parameter over the host, port and database, so the raw string is checked: no
  // fragment, and no parameter other than sslaccept.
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
test('S5 P12 guard: only a loopback studio_gate_chain URL passes, and a refusal never echoes the URL', () => {
  assert.doesNotThrow(() => assertDisposableTidbUrl('mysql://root@localhost:4000/studio_gate_chain'));
  assert.doesNotThrow(() => assertDisposableTidbUrl('mysql://root@127.0.0.1:4000/studio_gate_chain?sslaccept=strict'));
  const refused = [
    'mysql://root@tidb.example.com:4000/studio_gate_chain',
    'mysql://root@localhost:4000/studio_production',
    'mysql://root@localhost:4000/studio_gate_chain?database=other',
    'mysql://root@localhost:4000/studio_gate_chain#fragment',
  ];
  for (const url of refused) {
    assert.throws(
      () => assertDisposableTidbUrl(url),
      (error: unknown) => error instanceof Error && !error.message.includes(url),
      'a refused URL must throw without echoing it',
    );
  }
});

/** The holder hook: pauses the real saveTokens right after its draft lock returns, so it holds the draft row. */
function withDraftLockPause(db: StudioDb, pause: () => Promise<void>): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options?: unknown,
  ) => Promise<unknown>;
  const pausedTx = (tx: StudioTx): StudioTx =>
    overlay(tx, {
      lockDraft: async (key: Parameters<StudioTx['lockDraft']>[0]) => {
        const row = await tx.lockDraft(key);
        await pause();
        return row;
      },
    });
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options?: unknown) =>
      transaction((tx) => fn(pausedTx(tx)), options),
  });
}

/** The holder hook: pauses the real publish after its head is advanced, so it holds the head and every lock before commit. */
function withPublishPauseBeforeCommit(db: StudioDb, pause: () => Promise<void>): StudioDb {
  const transaction = db.$transaction.bind(db) as unknown as (
    fn: (tx: StudioTx) => Promise<unknown>,
    options?: unknown,
  ) => Promise<unknown>;
  const pausedTx = (tx: StudioTx): StudioTx =>
    overlay(tx, {
      advanceReleaseHead: async (releaseId: string, seq: number) => {
        await tx.advanceReleaseHead(releaseId, seq);
        await pause();
      },
    });
  return overlay(db, {
    $transaction: (fn: (tx: StudioTx) => Promise<unknown>, options?: unknown) =>
      transaction((tx) => fn(pausedTx(tx)), options),
  });
}

/**
 * Resolves 'blocked' once TiDB reports `table` in DATA_LOCK_WAITS, or 'settled' if the work finished first. The table
 * is read from KEY_INFO (JSON, db_name / table_name). Settling first means the second transaction never waited on the
 * lock the row is about, so the caller fails the row.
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

/** Global release state is reset before each row: the restore reads every project and draft and the head. */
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

async function seedProject(prisma: IntegrationPrismaClient, key: string): Promise<string> {
  const project = await prisma.project.create({
    data: { key, name: 'S5 P12 project', imageHosts: [], packageVersion: '0.2.0' },
  });
  await prisma.channel.create({ data: { projectId: project.id, name: 'production', policy: 'latest' } });
  return project.id;
}

async function seedDraft(prisma: IntegrationPrismaClient, scope: string, doc: TokenSetDoc, revision: number): Promise<string> {
  const row = await prisma.draft.create({
    data: {
      kind: 'tokens',
      scope,
      key: 'default',
      doc: doc as never,
      checksum: 's5p12-seed',
      revision,
      updatedById: OWNER.memberId,
    },
    select: { id: true },
  });
  return row.id;
}

/** The committed state's draft-set checksum, read with the plain reader the review uses. */
async function currentChecksum(db: StudioDb): Promise<string> {
  const read = await db.$transaction(async (tx) => readReleaseSnapshot(plainReleaseReader(tx)), TX_OPTIONS);
  return read.draftSetChecksum;
}

async function headState(prisma: IntegrationPrismaClient): Promise<{ releaseId: string | null; seq: number }> {
  const rows = await prisma.$queryRaw<Array<{ releaseId: string | null; seq: number }>>`
    SELECT \`releaseId\`, \`seq\` FROM \`ReleaseHead\` WHERE \`id\` = 'head'`;
  return rows[0] ?? { releaseId: null, seq: 0 };
}

function ctxFor(db: StudioDb): ServiceCtx {
  return { db, actor: OWNER, requestId: 'req-s5p12', clientIp: null, releases: releasePort };
}

function publishCtx(db: StudioDb): PublishCtx {
  return { db, actor: OWNER, requestId: 'req-s5p12-publish', clientIp: null, now: () => new Date() };
}

/** Runs one row on a fresh handle, with clean release state and an empty head, then drops its keys. */
function restoreRow(
  name: string,
  body: (run: { db: StudioDb; prisma: IntegrationPrismaClient; newKey: (p: string) => string; hold: (open: () => void) => void }) => Promise<void>,
): void {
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
    const openers: Array<() => void> = [];
    const newKey = (prefix: string) => {
      const key = uniqueKey(prefix);
      keys.push(key);
      return key;
    };
    const hold = (open: () => void) => {
      openers.push(open);
    };
    try {
      await resetReleaseState(prisma);
      await resetHeadToEmpty(prisma);
      await body({ db, prisma, newKey, hold });
    } finally {
      for (const open of openers.splice(0)) open();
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
// R12: restore vs a shared save. The save holds the shared draft row; the restore waits on Draft, then 409 stale.
// ---------------------------------------------------------------------------------------------

restoreRow('S5 P12 R12: a restore waits on a shared save that holds the draft row, then answers 409 stale and changes nothing', async ({ db, prisma, newKey, hold }) => {
  const key = newKey('s5p12-r12');
  await seedProject(prisma, key);
  await seedDraft(prisma, key, DOC_A, 1);
  const sharedDraftId = await seedDraft(prisma, 'shared', DOC_SHARED_OLD, 1);
  const first = await publishRelease(publishCtx(db), {
    idempotencyKey: randomUUID(),
    draftSetChecksum: await currentChecksum(db),
    notes: null,
  });
  // The client read the review before the save: the checksum names the state the restore must still find.
  const readChecksum = await currentChecksum(db);

  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => {
    markHeld = resolve;
  });
  let letSaveCommit!: () => void;
  const mayCommit = new Promise<void>((resolve) => {
    letSaveCommit = resolve;
  });
  hold(() => letSaveCommit());
  const pausedDb = withDraftLockPause(db, async () => {
    markHeld();
    await mayCommit;
  });
  const save = settle(
    saveTokens(
      { db: pausedDb, actor: OWNER, requestId: 'req-s5p12-save', clientIp: null, releases: releasePort },
      { scope: 'shared' },
      { expectedRevision: 1, doc: DOC_SHARED_NEW },
    ),
  );
  await held;

  const restore = settle(restoreReleaseToDrafts(ctxFor(db), { releaseId: first.id, expectedDraftSetChecksum: readChecksum }));
  try {
    assert.equal(await expectBlocked(prisma, restore, 'Draft'), 'blocked', 'the restore must wait on the shared draft the save holds');
  } finally {
    letSaveCommit();
  }
  const saved = await save;
  const restored = await restore;
  assert.equal(saved.ok, true, `the save must commit: ${saved.ok ? '' : String(saved.error)}`);
  assert.deepEqual(saved.ok ? saved.value : null, { scope: 'shared', revision: 2, changed: true });
  assert.equal(restored.ok, false, 'the restore must not succeed on the state it read before the save');
  if (restored.ok) return;
  assert.ok(restored.error instanceof StudioHandlerError, `expected a StudioHandlerError, got ${String(restored.error)}`);
  assert.equal(restored.error.code, 'CONFLICT');
  assert.equal(restored.error.reason, 'stale');

  // The save's document and revision are kept, nothing was restored, and no restore audit row exists.
  const row = await prisma.draft.findUnique({ where: { id: sharedDraftId } });
  assert.equal(row?.revision, 2);
  assert.deepEqual(row?.doc, DOC_SHARED_NEW);
  assert.equal((await headState(prisma)).seq, first.seq);
  assert.equal(await prisma.auditLog.count({ where: { action: 'release.restore_to_draft' } }), 0);
});

// ---------------------------------------------------------------------------------------------
// R13: restore vs publish. The publish holds the head until it commits; the restore waits on ReleaseHead, then 409.
// ---------------------------------------------------------------------------------------------

restoreRow('S5 P12 R13: a restore waits on a publish that holds the release head, then answers 409 stale on the new base', async ({ db, prisma, newKey, hold }) => {
  const key = newKey('s5p12-r13');
  await seedProject(prisma, key);
  const draftId = await seedDraft(prisma, key, DOC_A, 1);
  const first = await publishRelease(publishCtx(db), {
    idempotencyKey: randomUUID(),
    draftSetChecksum: await currentChecksum(db),
    notes: null,
  });
  // A second change for the next publish to carry; the restore target is still the first release.
  await prisma.draft.update({ where: { id: draftId }, data: { doc: DOC_B as never, checksum: 's5p12-second', revision: 2 } });
  const readChecksum = await currentChecksum(db);

  let markPaused!: () => void;
  const paused = new Promise<void>((resolve) => {
    markPaused = resolve;
  });
  let letPublishCommit!: () => void;
  const mayCommit = new Promise<void>((resolve) => {
    letPublishCommit = resolve;
  });
  hold(() => letPublishCommit());
  const pausedDb = withPublishPauseBeforeCommit(db, async () => {
    markPaused();
    await mayCommit;
  });
  const publish = settle(
    publishRelease(publishCtx(pausedDb), { idempotencyKey: randomUUID(), draftSetChecksum: readChecksum, notes: null }),
  );
  await paused;

  const restore = settle(restoreReleaseToDrafts(ctxFor(db), { releaseId: first.id, expectedDraftSetChecksum: readChecksum }));
  try {
    assert.equal(await expectBlocked(prisma, restore, 'ReleaseHead'), 'blocked', 'the restore must wait on the release head the publish holds');
  } finally {
    letPublishCommit();
  }
  const published = await publish;
  const restored = await restore;
  assert.equal(published.ok, true, `the publish must commit: ${published.ok ? '' : String(published.error)}`);
  if (!published.ok) return;
  assert.equal(published.value.seq, first.seq + 1);

  // The restore sees the new base (seq moved on), so its checksum no longer matches: 409, and nothing is restored.
  assert.equal(restored.ok, false, 'the restore must not succeed on the base it read before the publish');
  if (restored.ok) return;
  assert.ok(restored.error instanceof StudioHandlerError, `expected a StudioHandlerError, got ${String(restored.error)}`);
  assert.equal(restored.error.code, 'CONFLICT');
  assert.equal(restored.error.reason, 'stale');
  assert.equal((await headState(prisma)).seq, published.value.seq);
  const row = await prisma.draft.findUnique({ where: { id: draftId } });
  assert.equal(row?.revision, 2);
  assert.deepEqual(row?.doc, DOC_B);
});
