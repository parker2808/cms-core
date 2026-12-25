import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { TokenSetDoc } from '@parker2808/cms-core/release';

import { validateAuditMeta } from '../src/server/audit/audit-action-meta.ts';
import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { hashCanonical, ReleaseDataError } from '../src/server/releases/release-doc.ts';
import { revertTokens } from '../src/server/releases/revert.ts';
import { revertBodySchema } from '../src/server/releases/revert-body.ts';

// Revert service rows (S5 P11; design 2.5, Revision 1 item 4 and R1.1). The fake keeps a transaction
// snapshot (drafts and audit rows), so a throw restores both, and it records every read and write. Locking
// reads see the live rows. The release is a fixture: the head points at it, and its items carry blobs whose
// checksum is the hash of the document they were published with. No database is used.

type Row = Record<string, unknown>;
type DraftRow = { id: string; kind: string; scope: string; key: string; doc: unknown; checksum: string; revision: number };
type ProjectRow = { id: string; key: string; status: 'active' | 'archived' };
type Fixture = { kind: string; scope: string; key: string; doc: unknown };

type FakeOptions = {
  headReleaseId?: string | null;
  items?: Fixture[];
  // Stores a different document under this scope's blob, so the declared checksum no longer matches.
  tamperScope?: string;
  drafts?: DraftRow[];
  auditFails?: boolean;
  createP2002?: boolean;
};

const SHARED_RELEASE_DOC: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#101010' } } };
const BETA_RELEASE_DOC: TokenSetDoc = {
  schemaVersion: 1,
  values: { 'builder-accent': { light: '#1d4ed8' }, 'builder-text': { light: '#202020', dark: '#eeeeee' } },
};
const ALPHA_RELEASE_DOC: TokenSetDoc = { schemaVersion: 1, values: { 'builder-accent': { light: '#aa0000' } } };
const SHARED_DRAFT_DOC: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#ffffff' } } };
const BETA_DRAFT_DOC: TokenSetDoc = {
  schemaVersion: 1,
  values: { 'builder-accent': { light: '#0000ff' } },
};

const RELEASE_ITEMS: Fixture[] = [
  { kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_RELEASE_DOC },
  { kind: 'tokens', scope: 'beta', key: 'default', doc: BETA_RELEASE_DOC },
];

const PROJECTS: ProjectRow[] = [
  { id: 'p-alpha', key: 'alpha', status: 'active' },
  { id: 'p-beta', key: 'beta', status: 'active' },
  { id: 'p-delta', key: 'delta', status: 'archived' },
];

// The beta draft holds a value that differs from the release, at revision 3. The shared draft is at revision 4.
const SEED_DRAFTS: DraftRow[] = [
  { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_DRAFT_DOC, checksum: 'seed', revision: 4 },
  { id: 'd-beta', kind: 'tokens', scope: 'beta', key: 'default', doc: BETA_DRAFT_DOC, checksum: 'seed', revision: 3 },
];

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const editor: AuthenticatedActor = {
  memberId: 'm-editor',
  role: 'member',
  projects: { 'p-alpha': 'viewer', 'p-beta': 'editor' },
};
const unassigned: AuthenticatedActor = { memberId: 'm-none', role: 'member', projects: {} };

const FIXED_NOW = new Date('2026-12-25T10:00:00Z');

function copy<T>(value: T): T {
  return structuredClone(value);
}

/**
 * The Prisma client under the fake db. The integrity recorder reads it through a real StudioDb (wrapPrismaClientAsStudioDb),
 * so this stub takes the OpsError create and every other model is an inert delegate.
 */
function recorderClient(recorded: { opsErrors: Row[] }) {
  const noop = () => Promise.resolve(undefined);
  const inert = new Proxy({}, { get: () => noop });
  const opsError = {
    create: async ({ data }: { data: Row }) => {
      recorded.opsErrors.push(copy(data));
      return data;
    },
  };
  return new Proxy(
    {},
    { get: (_target, prop) => (prop === 'opsError' ? opsError : prop === '$disconnect' ? noop : inert) },
  );
}

function fakeStudio(options: FakeOptions = {}) {
  let drafts = copy(options.drafts ?? SEED_DRAFTS);
  let audits: Row[] = [];
  const projects = PROJECTS.map((row) => ({ ...row }));
  const headReleaseId = options.headReleaseId === undefined ? 'rel-1' : options.headReleaseId;
  const items = options.items ?? RELEASE_ITEMS;
  // The stored blob document: the published one, unless this scope's blob was tampered with.
  const stored = items.map((item) => ({
    kind: item.kind,
    scope: item.scope,
    key: item.key,
    blobChecksum: hashCanonical(item.doc),
    doc:
      item.scope === options.tamperScope
        ? ({ schemaVersion: 1, values: { 'builder-tampered': { light: '#000000' } } } as TokenSetDoc)
        : copy(item.doc),
  }));
  const release = { id: 'rel-1', seq: 1, itemCount: items.length };
  const reads: string[] = [];
  const writes: string[] = [];
  let transactions = 0;
  let ids = 0;

  function readRow(where: { kind: string; scope: string; key: string }): DraftRow | null {
    const row = drafts.find((d) => d.kind === where.kind && d.scope === where.scope && d.key === where.key);
    return row === undefined ? null : copy(row);
  }

  const tx = {
    lockReleaseHead: async () => {
      reads.push('lockReleaseHead');
      return { releaseId: headReleaseId, seq: headReleaseId === null ? 0 : 1 };
    },
    lockReleaseById: async (id: string) => {
      reads.push('lockReleaseById');
      return id === release.id ? { ...release } : null;
    },
    lockReleaseItems: async (releaseId: string, itemCount: number) => {
      reads.push('lockReleaseItems');
      if (releaseId !== release.id) throw new Error('fake: unknown release');
      if (stored.length !== itemCount) throw new Error('release items: row count differs from itemCount');
      return copy(stored);
    },
    lockProject: async (key: string) => {
      reads.push(`lockProject:${key}`);
      const project = projects.find((row) => row.key.toLowerCase() === key.toLowerCase());
      return project === undefined ? null : { project: { ...project }, channels: [] };
    },
    lockDraft: async (key: { kind: string; scope: string; key: string }) => {
      reads.push(`lockDraft:${key.scope}`);
      return readRow(key);
    },
    draft: {
      create: async (args: { data: Row }) => {
        writes.push('draft.create');
        if (options.createP2002) throw Object.assign(new Error('unique violation'), { code: 'P2002' });
        ids += 1;
        const id = `d-new-${ids}`;
        drafts.push({ id, ...(args.data as Omit<DraftRow, 'id'>), doc: copy(args.data.doc) });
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

  // The recorder's rows: the OpsError create and the db-level audit row, written outside the transaction.
  const recorded: { opsErrors: Row[]; dbAudits: Row[] } = { opsErrors: [], dbAudits: [] };
  const db = Object.assign(wrapPrismaClientAsStudioDb(recorderClient(recorded) as never), {
    project: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        reads.push(`project.findUnique:${where.key}`);
        const row = projects.find((p) => p.key.toLowerCase() === where.key.toLowerCase());
        return row === undefined ? null : { id: row.id };
      },
    },
    auditLog: {
      create: async ({ data }: { data: Row }) => {
        recorded.dbAudits.push(copy(data));
        return { id: 'a-db' };
      },
    },
    $transaction: async <R>(fn: (t: StudioTx) => Promise<R>) => {
      transactions += 1;
      const snapshot = { drafts: copy(drafts), audits: copy(audits) };
      try {
        return await fn(tx);
      } catch (error) {
        drafts = snapshot.drafts;
        audits = snapshot.audits;
        throw error;
      }
    },
  });

  return {
    db: db as unknown as StudioDb,
    reads,
    writes,
    transactions: () => transactions,
    audits: () => audits,
    draftRows: () => drafts,
    opsErrors: () => recorded.opsErrors,
    dbAudits: () => recorded.dbAudits,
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

function rowOf(studio: FakeStudio, scope: string): DraftRow | undefined {
  return studio.draftRows().find((row) => row.scope === scope);
}

const SHARED = { scope: 'shared' } as const;
const BETA = { scope: 'project', key: 'beta' } as const;
const ALPHA = { scope: 'project', key: 'alpha' } as const;

test('revert with no release is refused 422 no_release before any draft is read or written', async () => {
  const studio = fakeStudio({ headReleaseId: null });
  const error = await errorOf(revertTokens(ctxFor(owner, studio), BETA, { expectedRevision: 3 }));
  assert.equal(error.code, 'VALIDATION_ERROR');
  assert.equal(error.reason, 'no_release');
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.audits().length, 0);
  assert.deepEqual(studio.reads.filter((read) => read.startsWith('lockDraft')), []);
});

test('an editor reverts their project: the release document is written at revision + 1, with one draft.revert audit', async () => {
  const studio = fakeStudio();
  const result = await revertTokens(ctxFor(editor, studio), BETA, { expectedRevision: 3 });
  assert.deepEqual(result, { scope: 'beta', revision: 4, changed: true });
  assert.deepEqual(rowOf(studio, 'beta')?.doc, BETA_RELEASE_DOC);
  assert.equal(rowOf(studio, 'beta')?.revision, 4);
  assert.equal(rowOf(studio, 'beta')?.checksum, hashCanonical(BETA_RELEASE_DOC));
  assert.equal(studio.transactions(), 1);
  assert.equal(studio.audits().length, 1);
  const audit = studio.audits()[0]!;
  assert.equal(audit.action, 'draft.revert');
  assert.equal(audit.outcome, 'ok');
  assert.equal(audit.actorId, 'm-editor');
  assert.equal(audit.targetType, 'draft');
  assert.equal(audit.targetId, 'd-beta');
  assert.equal(audit.projectId, 'p-beta');
  assert.equal(audit.requestId, 'req-1');
  assert.deepEqual(audit.meta, { kind: 'tokens', scope: 'beta', key: 'default' });
});

test('the head is locked before the project and the draft: the lock order is head, project, draft', async () => {
  const studio = fakeStudio();
  await revertTokens(ctxFor(owner, studio), BETA, { expectedRevision: 3 });
  const locks = studio.reads.filter((read) => !read.startsWith('project.findUnique'));
  assert.deepEqual(locks, ['lockReleaseHead', 'lockProject:beta', 'lockDraft:beta', 'lockReleaseById', 'lockReleaseItems']);
});

test('a copy equal to the stored document writes nothing and audits nothing', async () => {
  const studio = fakeStudio({
    drafts: [{ id: 'd-beta', kind: 'tokens', scope: 'beta', key: 'default', doc: copy(BETA_RELEASE_DOC), checksum: 'seed', revision: 3 }],
  });
  const result = await revertTokens(ctxFor(owner, studio), BETA, { expectedRevision: 3 });
  assert.deepEqual(result, { scope: 'beta', revision: 3, changed: false });
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.audits().length, 0);
});

test('an item absent from the release empties the stored values; the row is kept, never deleted', async () => {
  const studio = fakeStudio({ items: [RELEASE_ITEMS[0]!] });
  const result = await revertTokens(ctxFor(owner, studio), BETA, { expectedRevision: 3 });
  assert.deepEqual(result, { scope: 'beta', revision: 4, changed: true });
  assert.deepEqual(rowOf(studio, 'beta')?.doc, { schemaVersion: 1, values: {} });
  assert.equal(studio.draftRows().filter((row) => row.scope === 'beta').length, 1);
});

test('an item absent from the release and no draft row: nothing is created or written', async () => {
  const studio = fakeStudio({ items: [RELEASE_ITEMS[0]!] });
  const result = await revertTokens(ctxFor(owner, studio), ALPHA, { expectedRevision: 0 });
  assert.deepEqual(result, { scope: 'alpha', revision: 0, changed: false });
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.audits().length, 0);
});

test('a release item with no draft row creates the row at revision 1, with an audit in the same transaction', async () => {
  const studio = fakeStudio({ items: [...RELEASE_ITEMS, { kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_RELEASE_DOC }] });
  const result = await revertTokens(ctxFor(owner, studio), ALPHA, { expectedRevision: 0 });
  assert.deepEqual(result, { scope: 'alpha', revision: 1, changed: true });
  assert.deepEqual(rowOf(studio, 'alpha')?.doc, ALPHA_RELEASE_DOC);
  assert.deepEqual(studio.writes, ['draft.create', 'auditLog.create']);
});

test('a first-create unique violation is 409 stale, and nothing is audited', async () => {
  const studio = fakeStudio({ items: [...RELEASE_ITEMS, { kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_RELEASE_DOC }], createP2002: true });
  const error = await errorOf(revertTokens(ctxFor(owner, studio), ALPHA, { expectedRevision: 0 }));
  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale');
  assert.equal(studio.audits().length, 0);
});

test('a stale expectedRevision is 409 stale, even when the copy would change nothing', async () => {
  const studio = fakeStudio();
  const error = await errorOf(revertTokens(ctxFor(owner, studio), BETA, { expectedRevision: 2 }));
  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale');
  assert.equal(studio.writes.length, 0);
  assert.equal(rowOf(studio, 'beta')?.revision, 3);
});

test('an archived project is 409 project_archived and nothing is written', async () => {
  const studio = fakeStudio({
    drafts: [...SEED_DRAFTS, { id: 'd-delta', kind: 'tokens', scope: 'delta', key: 'default', doc: BETA_DRAFT_DOC, checksum: 'seed', revision: 1 }],
  });
  const error = await errorOf(revertTokens(ctxFor(owner, studio), { scope: 'project', key: 'delta' }, { expectedRevision: 1 }));
  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'project_archived');
  assert.equal(studio.writes.length, 0);
});

test('a viewer of the project is 403 and no transaction starts', async () => {
  const studio = fakeStudio();
  const error = await errorOf(revertTokens(ctxFor(editor, studio), ALPHA, { expectedRevision: 0 }));
  assert.equal(error.code, 'FORBIDDEN');
  assert.equal(studio.transactions(), 0);
  assert.equal(studio.writes.length, 0);
});

test('an unassigned member is 404 before any transaction; an unknown key is 404 and writes nothing', async () => {
  const studio = fakeStudio();
  const unassignedError = await errorOf(revertTokens(ctxFor(unassigned, studio), BETA, { expectedRevision: 3 }));
  assert.equal(unassignedError.code, 'NOT_FOUND');
  assert.equal(studio.transactions(), 0);
  const unknown = await errorOf(revertTokens(ctxFor(owner, studio), { scope: 'project', key: 'nope' }, { expectedRevision: 0 }));
  assert.equal(unknown.code, 'NOT_FOUND');
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.audits().length, 0);
});

test('the shared layer is owner only: an editor is 403, an unassigned member is 404 (the service order), with no transaction', async () => {
  // The route's defineRoute check (draft.edit.shared, owner only) answers 403 to every other signed-in actor
  // before the service runs; the service itself checks project.read (any assignment) first, as save-tokens does.
  const studio = fakeStudio();
  const editorError = await errorOf(revertTokens(ctxFor(editor, studio), SHARED, { expectedRevision: 4 }));
  const unassignedError = await errorOf(revertTokens(ctxFor(unassigned, studio), SHARED, { expectedRevision: 4 }));
  assert.equal(editorError.code, 'FORBIDDEN');
  assert.equal(unassignedError.code, 'NOT_FOUND');
  assert.equal(studio.transactions(), 0);
});

test('the owner reverts the shared layer to the release shared document', async () => {
  const studio = fakeStudio();
  const result = await revertTokens(ctxFor(owner, studio), SHARED, { expectedRevision: 4 });
  assert.deepEqual(result, { scope: 'shared', revision: 5, changed: true });
  assert.deepEqual(rowOf(studio, 'shared')?.doc, SHARED_RELEASE_DOC);
  assert.equal(studio.audits()[0]?.projectId, null);
  assert.deepEqual(studio.audits()[0]?.meta, { kind: 'tokens', scope: 'shared', key: 'default' });
});

test('a tampered release blob is an integrity error (BLOB_CHECKSUM, not a StudioHandlerError): nothing is written and nothing is audited in the transaction', async () => {
  const studio = fakeStudio({ tamperScope: 'beta' });
  await assert.rejects(
    revertTokens(ctxFor(owner, studio), BETA, { expectedRevision: 3 }),
    (error: unknown) => error instanceof ReleaseDataError && error.code === 'BLOB_CHECKSUM',
  );
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.audits().length, 0);
  assert.deepEqual(rowOf(studio, 'beta')?.doc, BETA_DRAFT_DOC);
});

test('a tampered release blob is recorded after the rollback: one OpsError row and one release.integrity_failed audit at the release seq read', async () => {
  // Item 5: revert used to throw a plain error, so no integrity failure was recorded. Restore records it outside the transaction.
  const studio = fakeStudio({ tamperScope: 'beta' });
  await assert.rejects(revertTokens(ctxFor(owner, studio), BETA, { expectedRevision: 3 }));
  assert.deepEqual(
    studio.opsErrors().map((row) => [row.route, row.code, row.message]),
    [['releases', 'RELEASE_INTEGRITY', 'release integrity check failed']],
  );
  assert.equal(studio.dbAudits().length, 1);
  const audit = studio.dbAudits()[0]!;
  assert.equal(audit.action, 'release.integrity_failed');
  assert.equal(audit.outcome, 'error');
  assert.equal(audit.actorId, 'm-owner');
  assert.equal(audit.requestId, 'req-1');
  assert.deepEqual(audit.meta, { seq: 1 });
  assert.equal(studio.writes.length, 0);
});

test('an ordinary failure is not an integrity failure: an audit write error rolls back and records nothing', async () => {
  const studio = fakeStudio({ auditFails: true });
  await assert.rejects(revertTokens(ctxFor(owner, studio), BETA, { expectedRevision: 3 }), /audit write failed/);
  assert.deepEqual(studio.opsErrors(), []);
  assert.deepEqual(studio.dbAudits(), []);
});

test('an audit write failure rolls the draft write back: the stored document and revision are unchanged', async () => {
  const studio = fakeStudio({ auditFails: true });
  await assert.rejects(revertTokens(ctxFor(editor, studio), BETA, { expectedRevision: 3 }), /audit write failed/);
  assert.equal(studio.writes.includes('draft.updateMany'), true, 'the write ran before the audit');
  assert.deepEqual(rowOf(studio, 'beta')?.doc, BETA_DRAFT_DOC);
  assert.equal(rowOf(studio, 'beta')?.revision, 3);
  assert.equal(studio.audits().length, 0);
});

test('the body is strict: a non-negative integer revision only', () => {
  assert.equal(revertBodySchema.safeParse({ expectedRevision: 0 }).success, true);
  assert.equal(revertBodySchema.safeParse({ expectedRevision: -1 }).success, false);
  assert.equal(revertBodySchema.safeParse({ expectedRevision: 1.5 }).success, false);
  assert.equal(revertBodySchema.safeParse({}).success, false);
  assert.equal(revertBodySchema.safeParse({ expectedRevision: 0, doc: {} }).success, false);
});

test('the draft.revert audit meta holds the scope names only, and rejects anything else', () => {
  assert.deepEqual(validateAuditMeta('draft.revert', { kind: 'tokens', scope: 'beta', key: 'default' }), {
    kind: 'tokens',
    scope: 'beta',
    key: 'default',
  });
  assert.throws(() => validateAuditMeta('draft.revert', undefined), /required/);
  assert.throws(() => validateAuditMeta('draft.revert', { kind: 'tokens', scope: 'beta', key: 'default', doc: {} }), /unknown field/);
});
