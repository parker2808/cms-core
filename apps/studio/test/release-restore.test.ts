import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalStringify, type TokenSetDoc } from '@parker2808/cms-core/release';

import { validateAuditMeta } from '../src/server/audit/audit-action-meta.ts';
import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import {
  buildSnapshot,
  type DraftRow,
  draftSetChecksum,
  hashCanonical,
  releaseChecksum,
  ReleaseDataError,
} from '../src/server/releases/release-doc.ts';
import { restoreBodySchema } from '../src/server/releases/restore-body.ts';
import { restoreReleaseToDrafts } from '../src/server/releases/restore-to-draft.ts';

// Restore-to-draft service rows (S5 P12; design 2.5, R1.4, R1.5). The fake keeps a transaction snapshot (drafts
// and audit rows), so a throw restores both, and it records every read and write. Locking reads see the live rows.
// Two releases: rel-2 is the head (shared and alpha), rel-1 is the older one (shared, beta, and the archived delta).
// No database is used. The integrity recorder writes through the real StudioDb handle and is covered by the
// publish and read suites; here a tampered blob is checked for its error type and for the rollback.

type Row = Record<string, unknown>;
type ProjectRow = { id: string; key: string; status: 'active' | 'archived' };
type Stored = { releaseId: string; kind: string; scope: string; key: string; blobChecksum: string; doc: unknown };
type ReleaseRow = { id: string; seq: number; checksum: string; itemCount: number; sizeBytes: number };

type FakeOptions = {
  drafts?: DraftRow[];
  // Stores a different document under this release's blob, so the declared checksum no longer matches.
  tamperRelease?: string;
  auditFails?: boolean;
  createP2002?: boolean;
};

const SHARED_R2: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#101010' } } };
const ALPHA_R2: TokenSetDoc = { schemaVersion: 1, values: { 'builder-accent': { light: '#aa0000' } } };
const SHARED_R1: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#202020' } } };
// An orphan name ('builder-gone') and an invalid value ('builder-text' as a number) that the restore must drop.
const BETA_R1 = {
  schemaVersion: 1,
  values: { 'builder-accent': { light: '#1d4ed8' }, 'builder-gone': { light: '#000000' }, 'builder-text': { light: 123 } },
} as unknown as TokenSetDoc;
const DELTA_R1: TokenSetDoc = { schemaVersion: 1, values: { 'builder-accent': { light: '#123456' } } };

const SHARED_DRAFT: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#ffffff' } } };
const ALPHA_DRAFT: TokenSetDoc = { schemaVersion: 1, values: { 'builder-accent': { light: '#0000ff' } } };
const BETA_DRAFT: TokenSetDoc = { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.5 } } } };
const DELTA_DRAFT: TokenSetDoc = { schemaVersion: 1, values: { 'builder-accent': { light: '#fedcba' } } };

const ITEMS_BY_RELEASE: Record<string, Array<Omit<Stored, 'releaseId' | 'blobChecksum'>>> = {
  'rel-2': [
    { kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_R2 },
    { kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_R2 },
  ],
  'rel-1': [
    { kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_R1 },
    { kind: 'tokens', scope: 'beta', key: 'default', doc: BETA_R1 },
    { kind: 'tokens', scope: 'delta', key: 'default', doc: DELTA_R1 },
  ],
};

const PROJECTS: ProjectRow[] = [
  { id: 'p-alpha', key: 'alpha', status: 'active' },
  { id: 'p-beta', key: 'beta', status: 'active' },
  { id: 'p-delta', key: 'delta', status: 'archived' },
];

const SEED_DRAFTS: DraftRow[] = [
  { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_DRAFT, revision: 4 },
  { id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_DRAFT, revision: 2 },
  { id: 'd-beta', kind: 'tokens', scope: 'beta', key: 'default', doc: BETA_DRAFT, revision: 3 },
  { id: 'd-delta', kind: 'tokens', scope: 'delta', key: 'default', doc: DELTA_DRAFT, revision: 5 },
];

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const editor: AuthenticatedActor = {
  memberId: 'm-editor',
  role: 'member',
  projects: { 'p-alpha': 'editor', 'p-beta': 'editor' },
};

const FIXED_NOW = new Date('2026-12-25T10:00:00Z');
const HEAD_ID = 'rel-2';

function copy<T>(value: T): T {
  return structuredClone(value);
}

function releaseOf(id: string): ReleaseRow {
  const seq = id === 'rel-2' ? 2 : 1;
  const items = ITEMS_BY_RELEASE[id] ?? [];
  const checksum = releaseChecksum(
    items.map((item) => ({ kind: item.kind, scope: item.scope, key: item.key, checksum: hashCanonical(item.doc) })),
  );
  const sizeBytes = items.reduce((sum, item) => sum + Buffer.byteLength(canonicalStringify(item.doc), 'utf8'), 0);
  return { id, seq, checksum, itemCount: items.length, sizeBytes };
}

/** The draft-set checksum the client would have read, from the same functions the service calls. */
function expectedChecksum(drafts: DraftRow[]): string {
  const headItems = ITEMS_BY_RELEASE[HEAD_ID] ?? [];
  const snapshot = buildSnapshot({
    drafts,
    previousItems: headItems.map((item) => ({
      kind: item.kind,
      scope: item.scope,
      key: item.key,
      blobChecksum: hashCanonical(item.doc),
      doc: item.doc,
    })),
    projects: PROJECTS.map(({ key, status }) => ({ key, status })),
  });
  return draftSetChecksum({ baseSeq: 2, checksumDrafts: snapshot.checksumDrafts, channels: [] });
}

function fakeStudio(options: FakeOptions = {}) {
  let drafts = copy(options.drafts ?? SEED_DRAFTS);
  let audits: Row[] = [];
  const reads: string[] = [];
  const writes: string[] = [];
  const txOptions: unknown[] = [];
  let transactions = 0;
  let ids = 0;

  const storedItems = (releaseId: string): Stored[] =>
    (ITEMS_BY_RELEASE[releaseId] ?? []).map((item) => ({
      releaseId,
      kind: item.kind,
      scope: item.scope,
      key: item.key,
      // The checksum is the published document's; a tampered release stores a different document under it.
      blobChecksum: hashCanonical(item.doc),
      doc:
        releaseId === options.tamperRelease
          ? { schemaVersion: 1, values: { 'builder-tampered': { light: '#000' } } }
          : copy(item.doc),
    }));

  const tx = {
    // The restore's target check on the stale path (an unknown id is 404): a plain read, as the sizing read is.
    readReleaseById: async (id: string) => (id === 'rel-1' || id === 'rel-2' ? releaseOf(id) : null),
    lockReleaseHead: async () => {
      reads.push('lockReleaseHead');
      return { releaseId: HEAD_ID, seq: 2 };
    },
    lockAllProjects: async () => {
      reads.push('lockAllProjects');
      return PROJECTS.map((row) => ({ ...row, packageVersion: '0.2.0' }));
    },
    lockLatestChannels: async () => {
      reads.push('lockLatestChannels');
      return [];
    },
    lockAllDrafts: async () => {
      reads.push('lockAllDrafts');
      return copy(drafts);
    },
    lockReleaseById: async (id: string) => {
      reads.push(`lockReleaseById:${id}`);
      return id === 'rel-1' || id === 'rel-2' ? releaseOf(id) : null;
    },
    lockReleaseItems: async (releaseId: string, itemCount: number) => {
      reads.push(`lockReleaseItems:${releaseId}`);
      const rows = storedItems(releaseId);
      if (rows.length !== itemCount) throw new Error('release items: row count differs from itemCount');
      return rows;
    },
    draft: {
      create: async (args: { data: Row }) => {
        writes.push('draft.create');
        if (options.createP2002) throw Object.assign(new Error('unique violation'), { code: 'P2002' });
        ids += 1;
        const id = `d-new-${ids}`;
        drafts.push({ id, ...(args.data as Omit<DraftRow, 'id'>), doc: copy(args.data.doc) } as DraftRow);
        return { id };
      },
      updateMany: async (args: { where: { id: string; revision: number }; data: Row }) => {
        writes.push('draft.updateMany');
        const matched = drafts.filter((d) => d.id === args.where.id && d.revision === args.where.revision);
        for (const row of matched) Object.assign(row, copy(args.data));
        return { count: matched.length };
      },
    },
    auditLog: {
      create: async (args: { data: Row }) => {
        writes.push('auditLog.create');
        if (options.auditFails) throw new Error('audit write failed');
        ids += 1;
        audits.push({ id: `a-${ids}`, ...copy(args.data) });
        return { id: `a-${ids}` };
      },
    },
  } as unknown as StudioTx;

  // The sizing read: plain reads, not logged.
  const sizing = {
    readReleaseById: async (id: string) => (id === 'rel-1' || id === 'rel-2' ? releaseOf(id) : null),
    project: { findMany: async () => PROJECTS.map((row) => ({ id: row.id })) },
    draft: { findMany: async () => drafts.map((row) => ({ id: row.id })) },
    channel: { findMany: async () => [] },
  };

  const db = {
    $transaction: async <R>(fn: (t: StudioTx) => Promise<R>, options?: unknown) => {
      transactions += 1;
      txOptions.push(options);
      if (transactions === 1) return fn(sizing as unknown as StudioTx);
      const snapshot = { drafts: copy(drafts), audits: copy(audits) };
      try {
        return await fn(tx);
      } catch (error) {
        drafts = snapshot.drafts;
        audits = snapshot.audits;
        throw error;
      }
    },
  };

  return {
    db: db as unknown as StudioDb,
    reads,
    writes,
    txOptions,
    transactions: () => transactions,
    audits: () => audits,
    draftRows: () => drafts,
    sizingCount: () => transactions,
  };
}

type FakeStudio = ReturnType<typeof fakeStudio>;

function ctxFor(actor: AuthenticatedActor, studio: FakeStudio): ServiceCtx {
  return { db: studio.db, actor, requestId: 'req-1', clientIp: null, releases: releasePort, now: () => FIXED_NOW };
}

async function errorOf(promise: Promise<unknown>): Promise<StudioHandlerError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof StudioHandlerError, `expected a StudioHandlerError, got ${String(error)}`);
    return error;
  }
  assert.fail('expected the call to throw');
}

// The fake stores the checksum the service writes next to each row, so it is typed here for the checksum asserts.
type StoredDraft = DraftRow & { checksum?: string };

function rowOf(studio: FakeStudio, scope: string): StoredDraft | undefined {
  return studio.draftRows().find((row) => row.scope === scope) as StoredDraft | undefined;
}

test('a member who is not the owner is refused 403 before any read or write', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    restoreReleaseToDrafts(ctxFor(editor, studio), { releaseId: 'rel-1', expectedDraftSetChecksum: expectedChecksum(SEED_DRAFTS) }),
  );
  assert.equal(error.code, 'FORBIDDEN');
  assert.deepEqual(studio.reads, []);
  assert.deepEqual(studio.writes, []);
  assert.equal(studio.transactions(), 0);
});

test('an unknown release id is 404, after the head, projects and drafts are locked, with no write', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-missing', expectedDraftSetChecksum: expectedChecksum(SEED_DRAFTS) }),
  );
  assert.equal(error.code, 'NOT_FOUND');
  assert.deepEqual(studio.writes, []);
  assert.equal(studio.audits().length, 0);
});

test('a checksum that no longer matches the state is 409 stale, and nothing is written', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-1', expectedDraftSetChecksum: '0'.repeat(64) }),
  );
  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale');
  assert.deepEqual(studio.writes, []);
  assert.equal(studio.audits().length, 0);
});

test('the lock order is head, projects, channels, drafts, then the target release and its items', async () => {
  const studio = fakeStudio();
  await restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-1', expectedDraftSetChecksum: expectedChecksum(SEED_DRAFTS) });
  assert.deepEqual(studio.reads, [
    'lockReleaseHead',
    'lockAllProjects',
    'lockLatestChannels',
    'lockAllDrafts',
    'lockReleaseById:rel-2',
    'lockReleaseItems:rel-2',
    'lockReleaseById:rel-1',
    'lockReleaseItems:rel-1',
  ]);
});

test('restoring rel-1 writes each active scope from the release (sanitized), empties alpha, skips archived delta, one audit', async () => {
  const studio = fakeStudio();
  const result = await restoreReleaseToDrafts(ctxFor(owner, studio), {
    releaseId: 'rel-1',
    expectedDraftSetChecksum: expectedChecksum(SEED_DRAFTS),
  });
  assert.equal(result.seq, 1);
  assert.equal(result.changed, 3, 'shared, beta and alpha change; delta is archived');
  assert.deepEqual(rowOf(studio, 'shared')?.doc, SHARED_R1);
  assert.equal(rowOf(studio, 'shared')?.revision, 5);
  // beta's stored doc had an orphan and an invalid value: only the valid accent survives.
  assert.deepEqual(rowOf(studio, 'beta')?.doc, { schemaVersion: 1, values: { 'builder-accent': { light: '#1d4ed8' } } });
  // alpha is absent from rel-1, so its document is emptied rather than deleted: the revision moves on.
  assert.deepEqual(rowOf(studio, 'alpha')?.doc, { schemaVersion: 1, values: {} });
  assert.equal(rowOf(studio, 'alpha')?.revision, 3);
  // The archived scope is untouched.
  assert.deepEqual(rowOf(studio, 'delta')?.doc, DELTA_DRAFT);
  assert.equal(rowOf(studio, 'delta')?.revision, 5);
  assert.deepEqual(result.dropped, [
    { scope: 'beta', orphans: ['builder-gone'], invalid: ['builder-text'] },
  ]);
  assert.deepEqual(result.skippedArchived, ['delta']);
  assert.equal(studio.audits().length, 1);
  const audit = studio.audits()[0]!;
  assert.equal(audit.action, 'release.restore_to_draft');
  assert.equal(audit.outcome, 'ok');
  assert.equal(audit.actorId, 'm-owner');
  assert.equal(audit.targetType, 'release');
  assert.equal(audit.targetId, 'rel-1');
  assert.equal(audit.requestId, 'req-1');
  assert.deepEqual(audit.meta, { seq: 1, changed: 3 });
  assert.equal(studio.transactions(), 2, 'one sizing read, then one write transaction');
});

test('a missing row is created at revision 1 when the restored document has values', async () => {
  const studio = fakeStudio({ drafts: SEED_DRAFTS.filter((row) => row.scope !== 'beta') });
  // Without a beta draft, the checksum that the client read is computed from the same rows.
  const drafts = SEED_DRAFTS.filter((row) => row.scope !== 'beta');
  await restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-1', expectedDraftSetChecksum: expectedChecksum(drafts) });
  const beta = rowOf(studio, 'beta');
  assert.equal(beta?.revision, 1);
  assert.deepEqual(beta?.doc, { schemaVersion: 1, values: { 'builder-accent': { light: '#1d4ed8' } } });
  assert.equal(beta?.checksum, hashCanonical(beta?.doc));
});

test('restoring a release that already matches writes nothing and audits nothing', async () => {
  const studio = fakeStudio({
    drafts: [
      { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_R2, revision: 4 },
      { id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_R2, revision: 2 },
    ],
  });
  const drafts = [
    { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_R2, revision: 4 },
    { id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_R2, revision: 2 },
  ];
  const result = await restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-2', expectedDraftSetChecksum: expectedChecksum(drafts) });
  assert.deepEqual(result, { seq: 2, changed: 0, dropped: [], skippedArchived: ['delta'] });
  assert.deepEqual(studio.writes, []);
  assert.equal(studio.audits().length, 0);
});

test('a tampered target blob is refused with the integrity error, and nothing is written', async () => {
  const studio = fakeStudio({ tamperRelease: 'rel-1' });
  await assert.rejects(
    restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-1', expectedDraftSetChecksum: expectedChecksum(SEED_DRAFTS) }),
    (error: unknown) => error instanceof ReleaseDataError && error.code === 'BLOB_CHECKSUM',
  );
  assert.deepEqual(studio.writes, []);
  assert.equal(studio.audits().length, 0);
});

test('a failing audit rolls back every draft write of the restore', async () => {
  const before = copy(SEED_DRAFTS);
  const studio = fakeStudio({ auditFails: true });
  await assert.rejects(
    restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-1', expectedDraftSetChecksum: expectedChecksum(SEED_DRAFTS) }),
    /audit write failed/,
  );
  assert.deepEqual(studio.draftRows(), before);
  assert.equal(studio.audits().length, 0);
});

test('a unique violation on a created row is 409 stale, and the write is rolled back', async () => {
  const drafts = SEED_DRAFTS.filter((row) => row.scope !== 'beta');
  const studio = fakeStudio({ drafts, createP2002: true });
  const error = await errorOf(
    restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-1', expectedDraftSetChecksum: expectedChecksum(drafts) }),
  );
  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale');
  assert.equal(studio.audits().length, 0);
});

test('an unknown release id is 404 even with a stale checksum (the route promises 404), and nothing is written', async () => {
  // Item 4: the checksum compare used to run first, so this was 409 stale.
  const studio = fakeStudio();
  const error = await errorOf(
    restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-missing', expectedDraftSetChecksum: '0'.repeat(64) }),
  );
  assert.equal(error.code, 'NOT_FOUND');
  assert.deepEqual(studio.writes, []);
  assert.equal(studio.audits().length, 0);
});

test('a known release id with a stale checksum is still 409 stale', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-1', expectedDraftSetChecksum: '0'.repeat(64) }),
  );
  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale');
});

test('a non-token item in the target release is a data error, not written', async () => {
  const studio = fakeStudio();
  ITEMS_BY_RELEASE['rel-1']!.push({ kind: 'components', scope: 'shared', key: 'default', doc: SHARED_R1 });
  try {
    await assert.rejects(
      restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-1', expectedDraftSetChecksum: expectedChecksum(SEED_DRAFTS) }),
      (error: unknown) => error instanceof ReleaseDataError && error.code === 'UNKNOWN_KIND',
    );
    assert.deepEqual(studio.writes, []);
  } finally {
    ITEMS_BY_RELEASE['rel-1']!.pop();
  }
});

test('the write transaction is sized to the work: 10 s plus 10 ms per row, capped at 18 s, with a 5 s wait', async () => {
  const studio = fakeStudio();
  await restoreReleaseToDrafts(ctxFor(owner, studio), { releaseId: 'rel-1', expectedDraftSetChecksum: expectedChecksum(SEED_DRAFTS) });
  // Sizing: 3 items in rel-1 + 3 projects + 4 drafts + 0 channels = 10 rows, so 10000 + 10 * 10.
  assert.deepEqual(studio.txOptions[1], { maxWait: 5000, timeout: 10100 });
});

test('the restore body is strict: an unknown key or a malformed checksum is rejected', () => {
  const good = '0'.repeat(64);
  assert.equal(restoreBodySchema.safeParse({ expectedDraftSetChecksum: good }).success, true);
  assert.equal(restoreBodySchema.safeParse({ expectedDraftSetChecksum: good, extra: 1 }).success, false);
  assert.equal(restoreBodySchema.safeParse({ expectedDraftSetChecksum: 'A'.repeat(64) }).success, false);
  assert.equal(restoreBodySchema.safeParse({}).success, false);
});

test('release.restore_to_draft audit meta is exactly seq and changed', () => {
  assert.deepEqual(validateAuditMeta('release.restore_to_draft', { seq: 1, changed: 3 }), { seq: 1, changed: 3 });
  assert.throws(() => validateAuditMeta('release.restore_to_draft', { seq: 1 }), /changed/);
  assert.throws(() => validateAuditMeta('release.restore_to_draft', { seq: 1, changed: 3, dropped: [] }), /unknown field/);
});
