import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { TokenSetDoc } from '@parker2808/cms-core/release';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import {
  applyTokenImport,
  previewTokenImport,
  type TokenImportApplyInput,
} from '../src/server/tokens/import-tokens.ts';

// Import service rows (S4 P11, design rows I1 to I5 and the revision rows). The fake keeps a transaction
// snapshot (drafts and audit rows), so a throw restores both, and it records every read and write with
// whether it ran inside a transaction. Preview must show no transaction and no write. As on TiDB, a plain
// read inside the transaction sees its start snapshot, while lockProject and lockDraft see the live rows.

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;
type Read = { table: 'project' | 'draft'; op: 'findUnique' | 'lockProject' | 'lockDraft'; where: unknown };
type Write = { table: 'draft' | 'auditLog' | 'auditIp'; op: 'create' | 'updateMany'; data: Row; inTx: boolean };

type ProjectRow = { id: string; key: string; name: string; status: 'active' | 'archived'; archivedAt: Date | null };
type DraftRow = { id: string; kind: string; scope: string; key: string; doc: unknown; checksum: string; revision: number };

type FakeOptions = {
  drafts?: DraftRow[];
  // The audit create throws: the transaction must roll the draft write back.
  auditFails?: boolean;
  // Makes the first create fail with a unique violation (a concurrent first import of the same scope).
  createP2002?: boolean;
  // Another writer bumps the row between the read and the compare-and-swap.
  bumpBeforeUpdate?: boolean;
  // Another writer's commit to one row lands once, before this transaction's first read (the apply began before it).
  commitBeforeFirstRead?: { id: string; doc: TokenSetDoc };
};

const SHARED_DOC: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#101010' } } };
const BETA_DOC: TokenSetDoc = {
  schemaVersion: 1,
  values: {
    'builder-accent': { light: '#1d4ed8' },
    'builder-text': { light: '#202020', dark: '#eeeeee' },
  },
};

const PROJECTS: ProjectRow[] = [
  { id: 'p-alpha', key: 'alpha', name: 'Alpha', status: 'active', archivedAt: null },
  { id: 'p-beta', key: 'beta', name: 'Beta', status: 'active', archivedAt: null },
  { id: 'p-gamma', key: 'gamma', name: 'Gamma', status: 'active', archivedAt: null },
  { id: 'p-delta', key: 'delta', name: 'Delta', status: 'archived', archivedAt: new Date('2026-12-01T00:00:00Z') },
];

// The beta row carries an orphan, as stored before P7; an import drops it, as a save does.
const SEED_DRAFTS: DraftRow[] = [
  { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_DOC, checksum: 'seed', revision: 4 },
  {
    id: 'd-beta',
    kind: 'tokens',
    scope: 'beta',
    key: 'default',
    doc: { schemaVersion: 1, values: { ...BETA_DOC.values, 'builder-gone': { light: '#000000' } } },
    checksum: 'seed',
    revision: 3,
  },
];

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const editor: AuthenticatedActor = {
  memberId: 'm-editor',
  role: 'member',
  projects: { 'p-alpha': 'viewer', 'p-beta': 'editor' },
};
const unassigned: AuthenticatedActor = { memberId: 'm-none', role: 'member', projects: {} };

const FIXED_NOW = new Date('2026-12-24T10:00:00Z');

// Keys match the way TiDB's default collation does: case-insensitively.
function keyEq(a: unknown, b: unknown): boolean {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

function matchProject(row: ProjectRow, where: Where): boolean {
  return Object.entries(where).every(([field, value]) => {
    if (field === 'key') return keyEq(row.key, value);
    if (field === 'id') return row.id === value;
    throw new Error(`fake db: unsupported project field ${field}`);
  });
}

function matchDraft(row: DraftRow, where: Where): boolean {
  return Object.entries(where).every(([field, value]) => {
    if (field === 'kind_scope_key') {
      const compound = value as { kind: string; scope: string; key: string };
      return row.kind === compound.kind && row.scope === compound.scope && row.key === compound.key;
    }
    if (field === 'id') return row.id === value;
    if (field === 'revision') return row.revision === value;
    throw new Error(`fake db: unsupported draft field ${field}`);
  });
}

function copyDrafts(rows: DraftRow[]): DraftRow[] {
  return rows.map((row) => ({ ...row, doc: structuredClone(row.doc) }));
}

function fakeStudio(options: FakeOptions = {}) {
  let drafts = copyDrafts(options.drafts ?? SEED_DRAFTS);
  let auditRows: Row[] = [];
  let auditIps: Row[] = [];
  const projects = PROJECTS.map((row) => ({ ...row }));
  const reads: Read[] = [];
  const writes: Write[] = [];
  let transactions = 0;
  let inTx = false;
  let ids = 0;
  let bumped = false;
  // Other writers' commits, in order. Re-applied after our rollback: they are not ours to roll back.
  const elsewhere: Array<{ id: string; doc?: TokenSetDoc }> = [];
  let firstReadSeen = false;
  // The transaction-start snapshot of the draft rows: what a plain read inside the transaction sees.
  let txStart: DraftRow[] = [];

  function applyCommit(commit: { id: string; doc?: TokenSetDoc }): void {
    const target = drafts.find((draft) => draft.id === commit.id);
    if (target === undefined) return;
    target.revision += 1;
    if (commit.doc !== undefined) target.doc = structuredClone(commit.doc);
  }

  function commitElsewhere(commit: { id: string; doc?: TokenSetDoc }): void {
    applyCommit(commit);
    elsewhere.push(commit);
  }

  // The configured commit lands before this transaction's first read, once.
  function beforeFirstRead(): void {
    if (firstReadSeen) return;
    firstReadSeen = true;
    if (options.commitBeforeFirstRead) commitElsewhere(options.commitBeforeFirstRead);
  }

  function readRow(rows: DraftRow[], args: { where: Where }) {
    const row = rows.find((draft) => matchDraft(draft, args.where));
    if (row === undefined) return null;
    return { id: row.id, doc: structuredClone(row.doc), revision: row.revision };
  }

  // Outside a transaction (preview): the live rows.
  const draftFindUnique = async (args: { where: Where; select: Record<string, boolean> }) => {
    reads.push({ table: 'draft', op: 'findUnique', where: structuredClone(args.where) });
    return readRow(drafts, args);
  };

  const tx = {
    lockProject: async (key: string) => {
      reads.push({ table: 'project', op: 'lockProject', where: { key } });
      beforeFirstRead();
      const project = projects.find((row) => keyEq(row.key, key));
      if (project === undefined) return null;
      return { project: { ...project }, channels: [] };
    },
    lockDraft: async (key: { kind: string; scope: string; key: string }) => {
      reads.push({ table: 'draft', op: 'lockDraft', where: { kind_scope_key: structuredClone(key) } });
      beforeFirstRead();
      return readRow(drafts, { where: { kind_scope_key: key } });
    },
    draft: {
      findUnique: async (args: { where: Where; select: Record<string, boolean> }) => {
        reads.push({ table: 'draft', op: 'findUnique', where: structuredClone(args.where) });
        beforeFirstRead();
        return readRow(txStart, args);
      },
      create: async (args: { data: Row; select: Record<string, boolean> }) => {
        writes.push({ table: 'draft', op: 'create', data: structuredClone(args.data), inTx });
        if (options.createP2002) throw Object.assign(new Error('unique violation'), { code: 'P2002' });
        const data = args.data as Omit<DraftRow, 'id'>;
        ids += 1;
        const id = `d-new-${ids}`;
        drafts.push({ id, ...data, doc: structuredClone(data.doc) });
        return { id };
      },
      updateMany: async (args: { where: Where; data: Row }) => {
        writes.push({ table: 'draft', op: 'updateMany', data: structuredClone(args.data), inTx });
        if (options.bumpBeforeUpdate && !bumped) {
          bumped = true;
          commitElsewhere({ id: String(args.where.id) });
        }
        const matched = drafts.filter((draft) => matchDraft(draft, args.where));
        for (const row of matched) {
          const data = args.data as Partial<DraftRow>;
          Object.assign(row, { ...data, doc: structuredClone(data.doc ?? row.doc) });
        }
        return { count: matched.length };
      },
    },
    auditLog: {
      create: async (args: { data: Row }) => {
        writes.push({ table: 'auditLog', op: 'create', data: structuredClone(args.data), inTx });
        if (options.auditFails) throw new Error('audit write failed');
        ids += 1;
        const id = `a-${ids}`;
        auditRows.push({ id, ...structuredClone(args.data) });
        return { id };
      },
    },
    auditIp: {
      create: async (args: { data: Row }) => {
        writes.push({ table: 'auditIp', op: 'create', data: structuredClone(args.data), inTx });
        auditIps.push(structuredClone(args.data));
        return { id: `ip-${auditIps.length}` };
      },
    },
  } as unknown as StudioTx;

  const db = {
    project: {
      findUnique: async (args: { where: Where; select: Record<string, boolean> }) => {
        reads.push({ table: 'project', op: 'findUnique', where: structuredClone(args.where) });
        const row = projects.find((project) => matchProject(project, args.where));
        if (row === undefined) return null;
        return Object.fromEntries(Object.keys(args.select).map((field) => [field, row[field as keyof ProjectRow]]));
      },
    },
    draft: { findUnique: draftFindUnique },
    $transaction: async <R>(fn: (t: StudioTx) => Promise<R>) => {
      transactions += 1;
      const snapshot = { drafts: copyDrafts(drafts), auditRows: structuredClone(auditRows), auditIps: structuredClone(auditIps) };
      txStart = copyDrafts(drafts);
      inTx = true;
      try {
        return await fn(tx);
      } catch (error) {
        drafts = snapshot.drafts;
        auditRows = snapshot.auditRows;
        auditIps = snapshot.auditIps;
        for (const commit of elsewhere) applyCommit(commit);
        throw error;
      } finally {
        inTx = false;
      }
    },
  };

  return {
    db: db as unknown as StudioDb,
    reads,
    writes,
    auditRows: () => auditRows,
    auditIps: () => auditIps,
    transactions: () => transactions,
    draftRows: () => drafts,
  };
}

type FakeStudio = ReturnType<typeof fakeStudio>;

function ctxFor(actor: AuthenticatedActor, studio: FakeStudio, clientIp: string | null = null): ServiceCtx {
  return {
    db: studio.db,
    actor,
    requestId: 'req-1',
    clientIp,
    releases: releasePort,
    now: () => FIXED_NOW,
  };
}

async function errorOf(promise: Promise<unknown>): Promise<StudioHandlerError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof StudioHandlerError, 'expected a StudioHandlerError');
    return error;
  }
  assert.fail('expected the call to throw');
}

function errorShape(error: StudioHandlerError): Record<string, unknown> {
  return { name: error.name, code: error.code, reason: error.reason, message: error.message };
}

function draftOf(studio: FakeStudio, scope: string): DraftRow | undefined {
  return studio.draftRows().find((row) => row.scope === scope);
}

function draftWrites(studio: FakeStudio) {
  return studio.writes.filter((write) => write.table === 'draft');
}

function draftReads(studio: FakeStudio) {
  return studio.reads.filter((read) => read.table === 'draft');
}

const SHARED_TARGET = { scope: 'shared' } as const;
const BETA_TARGET = { scope: 'project', key: 'beta' } as const;

// Accepted: text (light, from #111827), surface (light, from #fff). Ignored: accent (url), @import.
const CSS_MIXED = `
.cms-core { --builder-accent: url(https://x.test/a.png); --builder-text: #111827 }
@import 'x.css';
.cms-core { --builder-surface: #fff }
</style><script>alert(1)</script>`;

test('I1: preview and apply accept only parser-valid values; url, @import and markup never reach a document', async () => {
  const studio = fakeStudio();
  const preview = await previewTokenImport(ctxFor(owner, studio), SHARED_TARGET, CSS_MIXED);
  assert.deepEqual(preview, {
    ok: true,
    preview: {
      scope: 'shared',
      revision: 4,
      acceptedCount: 2,
      ignoredCount: 2,
      accepted: ['builder-text', 'builder-surface'],
      ignored: ['builder-accent', "@import 'x.css'"],
    },
  });

  const applied = await applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, {
    css: CSS_MIXED,
    expectedRevision: 4,
  });
  assert.equal(applied.ok, true);
  const stored = JSON.stringify(draftOf(studio, 'shared')?.doc);
  assert.equal(stored.includes('url'), false);
  assert.equal(stored.includes('<'), false);
  assert.equal(stored.includes(';'), false);
  assert.deepEqual(draftOf(studio, 'shared')?.doc, {
    schemaVersion: 1,
    values: { 'builder-text': { light: '#111827' }, 'builder-surface': { light: '#ffffff' } },
  });
});

test('I2: a paste over 60000 characters is refused by preview and apply; exactly 60000 is accepted', async () => {
  const studio = fakeStudio();
  const tooLong = `/*${'a'.repeat(60000)}*/`;
  assert.equal(tooLong.length > 60000, true);

  assert.deepEqual(await previewTokenImport(ctxFor(owner, studio), SHARED_TARGET, tooLong), {
    ok: false,
    reason: 'too_long',
  });
  assert.deepEqual(
    await applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, { css: tooLong, expectedRevision: 4 }),
    { ok: false, reason: 'too_long' },
  );
  assert.equal(draftReads(studio).length, 0, 'an over-long paste reads no draft row');
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.transactions(), 0);

  const base = '.cms-core{--builder-text:#111827}';
  const exact = `${base}/*${'x'.repeat(60000 - base.length - 4)}*/`;
  assert.equal(exact.length, 60000);
  const result = await previewTokenImport(ctxFor(owner, studio), SHARED_TARGET, exact);
  assert.equal(result.ok, true);
});

test('I3: pathological input returns under a time bound', async () => {
  const studio = fakeStudio();
  const inputs = [
    '{'.repeat(60000),
    '}'.repeat(60000),
    '/*'.repeat(30000),
    '"'.repeat(60000),
    `.cms-core{${'--builder-text:#111111;'.repeat(2000)}`,
    `${'.a{'.repeat(15000)}`,
    `@${'x'.repeat(59990)};`,
  ];
  for (const css of inputs) {
    const started = performance.now();
    const result = await previewTokenImport(ctxFor(owner, studio), SHARED_TARGET, css);
    const elapsed = performance.now() - started;
    assert.equal(result.ok, true);
    assert.ok(elapsed < 2000, `preview took ${elapsed.toFixed(0)} ms`);
  }
});

test('I4: preview writes nothing, opens no transaction and audits nothing', async () => {
  const studio = fakeStudio();
  const before = JSON.stringify(studio.draftRows());
  const result = await previewTokenImport(ctxFor(owner, studio), SHARED_TARGET, CSS_MIXED);
  assert.equal(result.ok, true);
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.auditRows().length, 0);
  assert.equal(studio.transactions(), 0);
  assert.equal(JSON.stringify(studio.draftRows()), before);
});

test('I5: apply writes the draft and draft.import in one transaction, with the server counts', async () => {
  const studio = fakeStudio();
  const result = await applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, {
    css: CSS_MIXED,
    expectedRevision: 4,
  });
  assert.deepEqual(result, { ok: true, scope: 'shared', revision: 5, changed: true, acceptedCount: 2, ignoredCount: 2 });

  const audit = studio.auditRows();
  assert.equal(audit.length, 1);
  assert.equal(audit[0]?.action, 'draft.import');
  assert.equal(audit[0]?.outcome, 'ok');
  assert.equal(audit[0]?.actorId, 'm-owner');
  assert.equal(audit[0]?.targetType, 'draft');
  assert.equal(audit[0]?.targetId, 'd-shared');
  assert.equal(audit[0]?.projectId, null);
  assert.equal(audit[0]?.requestId, 'req-1');
  assert.deepEqual(audit[0]?.meta, { acceptedCount: 2, ignoredCount: 2 });
  assert.equal(audit[0]?.at instanceof Date, true);

  const writesInTx = studio.writes.filter((write) => write.inTx).map((write) => `${write.table}.${write.op}`);
  assert.deepEqual(writesInTx, ['draft.updateMany', 'auditLog.create']);
  assert.equal(studio.transactions(), 1);
});

test('I5: client-sent counts are never trusted; the audit meta is the server count', async () => {
  const studio = fakeStudio();
  const input = { css: CSS_MIXED, expectedRevision: 4, acceptedCount: 99, ignoredCount: 99 } as TokenImportApplyInput;
  await applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, input);
  assert.deepEqual(studio.auditRows()[0]?.meta, { acceptedCount: 2, ignoredCount: 2 });
});

test('I5: an audit failure rolls the draft write back', async () => {
  const studio = fakeStudio({ auditFails: true });
  const before = JSON.stringify(studio.draftRows());
  await assert.rejects(
    applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, { css: CSS_MIXED, expectedRevision: 4 }),
    /audit write failed/,
  );
  assert.equal(draftWrites(studio).length, 1, 'the draft write was attempted before the audit');
  assert.equal(JSON.stringify(studio.draftRows()), before);
  assert.equal(studio.auditRows().length, 0);
});

test('a stale revision writes no draft and no audit', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, { css: CSS_MIXED, expectedRevision: 3 }),
  );
  assert.deepEqual(errorShape(error), {
    name: 'StudioHandlerError',
    code: 'CONFLICT',
    reason: 'stale',
    message: 'CONFLICT',
  });
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.auditRows().length, 0);
});

test('an archived project is refused with 409 by preview and by apply, and nothing is written', async () => {
  const studio = fakeStudio();
  const archivedTarget = { scope: 'project', key: 'delta' } as const;
  const previewError = await errorOf(previewTokenImport(ctxFor(owner, studio), archivedTarget, CSS_MIXED));
  assert.equal(previewError.code, 'CONFLICT');
  assert.equal(previewError.reason, 'project_archived');

  const applyError = await errorOf(
    applyTokenImport(ctxFor(owner, studio), archivedTarget, { css: CSS_MIXED, expectedRevision: 0 }),
  );
  assert.equal(applyError.code, 'CONFLICT');
  assert.equal(applyError.reason, 'project_archived');
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.auditRows().length, 0);
});

test('an unknown key and an unassigned key give the same NOT_FOUND, before any draft read', async () => {
  const studio = fakeStudio();
  const unknownTarget = { scope: 'project', key: 'nope' } as const;
  const unassignedTarget = { scope: 'project', key: 'gamma' } as const;
  const input = { css: CSS_MIXED, expectedRevision: 0 };

  const unknown = await errorOf(applyTokenImport(ctxFor(editor, studio), unknownTarget, input));
  const unassigned = await errorOf(applyTokenImport(ctxFor(editor, studio), unassignedTarget, input));
  assert.deepEqual(errorShape(unknown), errorShape(unassigned));
  assert.equal(unknown.code, 'NOT_FOUND');

  const previewUnknown = await errorOf(previewTokenImport(ctxFor(editor, studio), unknownTarget, CSS_MIXED));
  const previewUnassigned = await errorOf(previewTokenImport(ctxFor(editor, studio), unassignedTarget, CSS_MIXED));
  assert.deepEqual(errorShape(previewUnknown), errorShape(previewUnassigned));

  assert.equal(draftReads(studio).length, 0, 'no token row is read for a key the actor cannot see');
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.transactions(), 0);
});

test('a viewer of an assigned project gets FORBIDDEN before any draft read', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    applyTokenImport(ctxFor(editor, studio), { scope: 'project', key: 'alpha' }, { css: CSS_MIXED, expectedRevision: 0 }),
  );
  assert.equal(error.code, 'FORBIDDEN');
  assert.equal(draftReads(studio).length, 0);
  assert.equal(studio.writes.length, 0);
});

test('shared import: a member with an assignment gets FORBIDDEN, one with none gets NOT_FOUND', async () => {
  const studio = fakeStudio();
  const forbidden = await errorOf(
    applyTokenImport(ctxFor(editor, studio), SHARED_TARGET, { css: CSS_MIXED, expectedRevision: 4 }),
  );
  assert.equal(forbidden.code, 'FORBIDDEN');
  const notFound = await errorOf(
    applyTokenImport(ctxFor(unassigned, studio), SHARED_TARGET, { css: CSS_MIXED, expectedRevision: 4 }),
  );
  assert.equal(notFound.code, 'NOT_FOUND');
  assert.equal(draftReads(studio).length, 0);
  assert.equal(studio.writes.length, 0);
});

test('an owner with an unknown key gets NOT_FOUND from the lock, not a write', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    applyTokenImport(ctxFor(owner, studio), { scope: 'project', key: 'nope' }, { css: CSS_MIXED, expectedRevision: 0 }),
  );
  assert.equal(error.code, 'NOT_FOUND');
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.auditRows().length, 0);
});

test('an editor imports into their project; the stored key is the draft scope, not the caller casing', async () => {
  const studio = fakeStudio();
  const result = await applyTokenImport(ctxFor(editor, studio), { scope: 'project', key: 'BETA' }, {
    css: '.cms-core{--builder-surface:#ffffff}',
    expectedRevision: 3,
  });
  assert.deepEqual(result, { ok: true, scope: 'beta', revision: 4, changed: true, acceptedCount: 1, ignoredCount: 0 });
  assert.equal(draftOf(studio, 'BETA'), undefined);
  assert.equal(studio.auditRows()[0]?.projectId, 'p-beta');
  assert.equal(studio.auditRows()[0]?.targetId, 'd-beta');
});

test('merge: a pasted light value keeps the stored dark value of the same token', async () => {
  const studio = fakeStudio();
  await applyTokenImport(ctxFor(editor, studio), BETA_TARGET, {
    css: '.cms-core{--builder-text:#111111}',
    expectedRevision: 3,
  });
  assert.deepEqual(draftOf(studio, 'beta')?.doc, {
    schemaVersion: 1,
    values: {
      'builder-accent': { light: '#1d4ed8' },
      'builder-text': { light: '#111111', dark: '#eeeeee' },
    },
  });
});

test('merge: a pasted dark value needs a light value in the paste or the stored document', async () => {
  const studio = fakeStudio();
  const noLight = await applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, {
    css: '[data-theme=dark]{--builder-chrome:#171c26}',
    expectedRevision: 4,
  });
  assert.deepEqual(noLight, { ok: true, scope: 'shared', revision: 4, changed: false, acceptedCount: 0, ignoredCount: 1 });
  assert.equal(studio.writes.length, 0, 'a paste with nothing accepted writes nothing');
  assert.equal(studio.auditRows().length, 0);

  const withLight = await applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, {
    css: '[data-theme=dark]{--builder-text:#f1f4f9}',
    expectedRevision: 4,
  });
  assert.deepEqual(withLight, { ok: true, scope: 'shared', revision: 5, changed: true, acceptedCount: 1, ignoredCount: 0 });
  assert.deepEqual(draftOf(studio, 'shared')?.doc, {
    schemaVersion: 1,
    values: { 'builder-text': { light: '#101010', dark: '#f1f4f9' } },
  });
});

test('orphans stored before the import are dropped on apply, as a save drops them', async () => {
  const studio = fakeStudio();
  await applyTokenImport(ctxFor(editor, studio), BETA_TARGET, {
    css: '.cms-core{--builder-surface:#ffffff}',
    expectedRevision: 3,
  });
  const names = Object.keys((draftOf(studio, 'beta')?.doc as TokenSetDoc).values);
  assert.deepEqual(names.sort(), ['builder-accent', 'builder-surface', 'builder-text']);
});

test('an import that changes nothing writes nothing and audits nothing', async () => {
  const studio = fakeStudio();
  const result = await applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, {
    css: '.cms-core{--builder-text:#101010}',
    expectedRevision: 4,
  });
  assert.deepEqual(result, { ok: true, scope: 'shared', revision: 4, changed: false, acceptedCount: 1, ignoredCount: 0 });
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.auditRows().length, 0);
});

test('the first import creates revision 1 and audits the new row', async () => {
  const studio = fakeStudio({ drafts: [] });
  const result = await applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, {
    css: '.cms-core{--builder-text:#101010}',
    expectedRevision: 0,
  });
  assert.deepEqual(result, { ok: true, scope: 'shared', revision: 1, changed: true, acceptedCount: 1, ignoredCount: 0 });
  assert.equal(studio.writes[0]?.op, 'create');
  assert.equal(studio.writes[0]?.data.revision, 1);
  assert.equal(studio.auditRows()[0]?.targetId, 'd-new-1');
});

test('a unique violation on the first import is stale, with no audit', async () => {
  const studio = fakeStudio({ drafts: [], createP2002: true });
  const error = await errorOf(
    applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, { css: '.cms-core{--builder-text:#101010}', expectedRevision: 0 }),
  );
  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale');
  assert.equal(studio.auditRows().length, 0);
});

test('a lost compare-and-swap is stale, with no audit', async () => {
  const studio = fakeStudio({ bumpBeforeUpdate: true });
  const error = await errorOf(
    applyTokenImport(ctxFor(owner, studio), SHARED_TARGET, { css: CSS_MIXED, expectedRevision: 4 }),
  );
  assert.equal(error.reason, 'stale');
  assert.equal(studio.auditRows().length, 0);
  assert.equal(draftOf(studio, 'shared')?.revision, 5, 'the other writer keeps its revision');
});

test('the audit IP goes through the pepper and is linked to the audit row; requestId is kept', async () => {
  const keys = ['AUDIT_IP_PEPPER_CURRENT', 'AUDIT_IP_PEPPER_1'] as const;
  const saved = keys.map((key) => process.env[key]);
  process.env.AUDIT_IP_PEPPER_CURRENT = '1';
  process.env.AUDIT_IP_PEPPER_1 = 'ab'.repeat(32);
  try {
    const studio = fakeStudio();
    await applyTokenImport(ctxFor(owner, studio, '203.0.113.7'), SHARED_TARGET, {
      css: CSS_MIXED,
      expectedRevision: 4,
    });
    const audit = studio.auditRows()[0];
    const ip = studio.auditIps()[0];
    assert.equal(audit?.requestId, 'req-1');
    assert.equal(ip?.auditId, audit?.id);
    assert.match(String(ip?.ipHmac), /^[0-9a-f]{64}$/);
    assert.equal(String(ip?.ipHmac).includes('203.0.113.7'), false);
  } finally {
    keys.forEach((key, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }
});

// S4 P7 fix, the same race as save-tokens.ts. The stored row is at revision 3 (BETA_DOC) when the apply
// starts. Another writer commits OTHER_DOC at revision 4 before this apply's first read. A plain read sees
// revision 3, and this paste adds nothing to BETA_DOC, so it would return "no change". The locking read sees 4.
const OTHER_DOC: TokenSetDoc = { schemaVersion: 1, values: { 'builder-surface': { light: '#ffffff' } } };

function betaAtRevision3(extra: Partial<FakeOptions> = {}): FakeOptions {
  return {
    drafts: [{ id: 'd-beta', kind: 'tokens', scope: 'beta', key: 'default', doc: BETA_DOC, checksum: 'seed', revision: 3 }],
    ...extra,
  };
}

test('an apply that began before another commit: the old paste at the old revision is 409 stale, not no change', async () => {
  const studio = fakeStudio(betaAtRevision3({ commitBeforeFirstRead: { id: 'd-beta', doc: OTHER_DOC } }));
  const error = await errorOf(
    applyTokenImport(ctxFor(editor, studio), BETA_TARGET, { css: '.cms-core{--builder-text:#202020}', expectedRevision: 3 }),
  );

  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale', 'not a no-change return');
  assert.equal(studio.writes.length, 0);
  assert.equal(studio.auditRows().length, 0);
  assert.equal(draftOf(studio, 'beta')?.revision, 4, 'the other writer’s revision stands');
  assert.deepEqual(draftOf(studio, 'beta')?.doc, OTHER_DOC);
});

test('an apply at the current revision after another commit still writes, pinned to that revision', async () => {
  const studio = fakeStudio(betaAtRevision3({ commitBeforeFirstRead: { id: 'd-beta', doc: OTHER_DOC } }));
  const result = await applyTokenImport(ctxFor(editor, studio), BETA_TARGET, {
    css: '.cms-core{--builder-text:#111111}',
    expectedRevision: 4,
  });

  assert.deepEqual(result, { ok: true, scope: 'beta', revision: 5, changed: true, acceptedCount: 1, ignoredCount: 0 });
  assert.deepEqual(draftWrites(studio)[0]?.data.revision, 5);
  assert.deepEqual(draftOf(studio, 'beta')?.doc, {
    schemaVersion: 1,
    values: { 'builder-surface': { light: '#ffffff' }, 'builder-text': { light: '#111111' } },
  });
});

test('apply lock order: the project row, then the draft row, both as current reads', async () => {
  const studio = fakeStudio(betaAtRevision3());
  await applyTokenImport(ctxFor(editor, studio), BETA_TARGET, { css: '.cms-core{--builder-text:#111111}', expectedRevision: 3 });
  assert.deepEqual(
    studio.reads.map((read) => [read.table, read.op]),
    [
      ['project', 'findUnique'],
      ['project', 'lockProject'],
      ['draft', 'lockDraft'],
    ],
  );
});
