import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { canonicalStringify, type TokenSetDoc } from '@parker2808/cms-core/release';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { saveTokens } from '../src/server/tokens/save-tokens.ts';

// Save service rows (S4 P7). Like TiDB, a plain read (draft.findUnique) sees the transaction-start snapshot,
// while the locking reads (lockProject, lockDraft) see the live rows. A throw restores our writes, not other
// writers' commits, and every read and write is recorded. It has no auditLog delegate: any audit write would throw here.

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;
type Read = { table: 'project' | 'draft'; op: 'findUnique' | 'lockProject' | 'lockDraft'; where: unknown };
type Write = { op: 'create' | 'updateMany'; where?: Where; data: Row };

type ProjectRow = { id: string; key: string; name: string; status: 'active' | 'archived'; archivedAt: Date | null };
type DraftRow = { id: string; kind: string; scope: string; key: string; doc: unknown; checksum: string; revision: number };

type FakeOptions = {
  // Simulates another writer that bumps the row between the read and the compare-and-swap.
  bumpBeforeUpdate?: boolean;
  // Makes create fail with a unique violation (a concurrent first save of the same scope).
  createP2002?: boolean;
  drafts?: DraftRow[];
  // Another writer's commit to one row lands once, before this transaction's first read. The save then
  // began before that commit: its plain reads still see the old row, and its locking reads see the new one.
  commitBeforeFirstRead?: { id: string; doc: TokenSetDoc };
};

const SHARED_DOC: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#101010' } } };
const BETA_DOC: TokenSetDoc = {
  schemaVersion: 1,
  values: {
    'builder-accent': { light: '#1d4ed8' },
    'builder-text': { light: '#202020' },
  },
};

const PROJECTS: ProjectRow[] = [
  { id: 'p-alpha', key: 'alpha', name: 'Alpha', status: 'active', archivedAt: null },
  { id: 'p-beta', key: 'beta', name: 'Beta', status: 'active', archivedAt: null },
  { id: 'p-gamma', key: 'gamma', name: 'Gamma', status: 'active', archivedAt: null },
  { id: 'p-delta', key: 'delta', name: 'Delta', status: 'archived', archivedAt: new Date('2026-12-01T00:00:00Z') },
];

const BETA_SEED: DraftRow = {
  id: 'd-beta',
  kind: 'tokens',
  scope: 'beta',
  key: 'default',
  // An orphan and a valid override, as stored before P7 (orphans are dropped on save).
  doc: { schemaVersion: 1, values: { ...BETA_DOC.values, 'builder-gone': { light: '#000000' } } },
  checksum: 'seed',
  revision: 3,
};

const SEED_DRAFTS: DraftRow[] = [
  {
    id: 'd-shared',
    kind: 'tokens',
    scope: 'shared',
    key: 'default',
    doc: SHARED_DOC,
    checksum: 'seed',
    revision: 4,
  },
  BETA_SEED,
];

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
    if (typeof value === 'object' && value !== null) throw new Error(`fake db: unsupported operator on ${field}`);
    throw new Error(`fake db: unsupported draft field ${field}`);
  });
}

function copyDrafts(rows: DraftRow[]): DraftRow[] {
  return rows.map((row) => ({ ...row }));
}

function fakeStudio(options: FakeOptions = {}) {
  let drafts = copyDrafts(options.drafts ?? SEED_DRAFTS);
  const projects = PROJECTS.map((row) => ({ ...row }));
  const reads: Read[] = [];
  const writes: Write[] = [];
  let bumped = false;
  // Other writers' commits, in order. Re-applied after our rollback: they are not ours to roll back.
  const elsewhere: Array<{ id: string; doc?: TokenSetDoc }> = [];
  let firstReadSeen = false;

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

  // The configured commit lands before our first read of this transaction, once.
  function beforeFirstRead(): void {
    if (firstReadSeen) return;
    firstReadSeen = true;
    if (options.commitBeforeFirstRead) commitElsewhere(options.commitBeforeFirstRead);
  }

  // `start` is the transaction-start snapshot: plain reads see it. Locking reads and writes see the live rows.
  function makeTx(start: DraftRow[]): StudioTx {
    return {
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
        const row = drafts.find((draft) => matchDraft(draft, { kind_scope_key: key }));
        if (row === undefined) return null;
        return { id: row.id, doc: structuredClone(row.doc), revision: row.revision };
      },
      draft: {
        findUnique: async (args: { where: Where; select: Record<string, boolean> }) => {
          reads.push({ table: 'draft', op: 'findUnique', where: structuredClone(args.where) });
          beforeFirstRead();
          const row = start.find((draft) => matchDraft(draft, args.where));
          if (row === undefined) return null;
          return { id: row.id, doc: structuredClone(row.doc), revision: row.revision };
        },
        create: async (args: { data: Row }) => {
          writes.push({ op: 'create', data: structuredClone(args.data) });
          if (options.createP2002) throw Object.assign(new Error('unique violation'), { code: 'P2002' });
          const data = args.data as Omit<DraftRow, 'id'>;
          drafts.push({ id: `d-${drafts.length + 1}`, ...data, doc: structuredClone(data.doc) });
          return { id: `d-${drafts.length}` };
        },
        updateMany: async (args: { where: Where; data: Row }) => {
          writes.push({ op: 'updateMany', where: structuredClone(args.where), data: structuredClone(args.data) });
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
    } as unknown as StudioTx;
  }

  const db = {
    project: {
      findUnique: async (args: { where: Where; select: Record<string, boolean> }) => {
        reads.push({ table: 'project', op: 'findUnique', where: structuredClone(args.where) });
        const row = projects.find((project) => matchProject(project, args.where));
        if (row === undefined) return null;
        return Object.fromEntries(Object.keys(args.select).map((field) => [field, row[field as keyof ProjectRow]]));
      },
    },
    $transaction: async <R>(fn: (t: StudioTx) => Promise<R>) => {
      const start = copyDrafts(drafts);
      try {
        return await fn(makeTx(start));
      } catch (error) {
        drafts = copyDrafts(start);
        for (const commit of elsewhere) applyCommit(commit);
        throw error;
      }
    },
  };

  return {
    db: db as unknown as StudioDb,
    reads,
    writes,
    draftRows: () => drafts,
  };
}

type FakeStudio = ReturnType<typeof fakeStudio>;

function ctxFor(actor: AuthenticatedActor, studio: FakeStudio): ServiceCtx {
  return { db: studio.db, actor, requestId: 'req-1', clientIp: null, releases: releasePort };
}

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const member: AuthenticatedActor = {
  memberId: 'm-member',
  role: 'member',
  projects: { 'p-alpha': 'viewer', 'p-beta': 'editor' },
};
const unassigned: AuthenticatedActor = { memberId: 'm-none', role: 'member', projects: {} };

async function errorOf(promise: Promise<unknown>): Promise<StudioHandlerError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof StudioHandlerError, 'expected a StudioHandlerError');
    return error;
  }
  assert.fail('expected the save to throw');
}

function errorShape(error: StudioHandlerError): Record<string, unknown> {
  return { name: error.name, code: error.code, reason: error.reason, message: error.message };
}

function sha256(doc: TokenSetDoc): string {
  return createHash('sha256').update(canonicalStringify(doc)).digest('hex');
}

const ALPHA_DOC: TokenSetDoc = { schemaVersion: 1, values: { 'builder-accent': { light: '#0f766e' } } };

function draftReads(studio: FakeStudio) {
  return studio.reads.filter((read) => read.table === 'draft');
}

test('W1: an editor cannot write the shared layer, and nothing is read or written', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    saveTokens(ctxFor(member, studio), { scope: 'shared' }, { expectedRevision: 4, doc: SHARED_DOC }),
  );

  assert.equal(error.code, 'FORBIDDEN');
  assert.equal(studio.reads.length, 0);
  assert.equal(studio.writes.length, 0);
});

test('W1: a viewer cannot write a project override; only the id is read, and no lock or draft row', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    saveTokens(ctxFor(member, studio), { scope: 'project', key: 'alpha' }, { expectedRevision: 0, doc: ALPHA_DOC }),
  );

  assert.equal(error.code, 'FORBIDDEN');
  assert.deepEqual(
    studio.reads.map((read) => [read.table, read.op]),
    [['project', 'findUnique']],
    'only the project id is read before the refusal',
  );
  assert.equal(studio.writes.length, 0);
});

test('unknown key and unassigned project give the same NOT_FOUND after the same single id read', async () => {
  const studio = fakeStudio();
  const input = { expectedRevision: 0, doc: BETA_DOC };
  const unassignedError = await errorOf(saveTokens(ctxFor(member, studio), { scope: 'project', key: 'gamma' }, input));
  const unknownError = await errorOf(saveTokens(ctxFor(member, studio), { scope: 'project', key: 'no-such' }, input));

  assert.equal(unassignedError.code, 'NOT_FOUND');
  assert.deepEqual(errorShape(unassignedError), errorShape(unknownError));
  assert.deepEqual(
    studio.reads.map((read) => [read.table, read.op]),
    [
      ['project', 'findUnique'],
      ['project', 'findUnique'],
    ],
    'no lock and no draft row for a denied or unknown key',
  );
  assert.equal(studio.writes.length, 0);
});

test('an unassigned member gets NOT_FOUND for the shared layer before any read', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    saveTokens(ctxFor(unassigned, studio), { scope: 'shared' }, { expectedRevision: 4, doc: SHARED_DOC }),
  );

  assert.equal(error.code, 'NOT_FOUND');
  assert.equal(studio.reads.length, 0);
  assert.equal(studio.writes.length, 0);
});

test('an owner with an unknown key gets NOT_FOUND from the lock, with no draft read or write', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    saveTokens(ctxFor(owner, studio), { scope: 'project', key: 'no-such' }, { expectedRevision: 0, doc: BETA_DOC }),
  );

  assert.equal(error.code, 'NOT_FOUND');
  assert.equal(draftReads(studio).length, 0);
  assert.equal(studio.writes.length, 0);
});

test('the owner replaces the shared document, revision 4 to 5, with a pinned compare-and-swap', async () => {
  const studio = fakeStudio();
  const next: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#111111' } } };
  const result = await saveTokens(ctxFor(owner, studio), { scope: 'shared' }, { expectedRevision: 4, doc: next });

  assert.deepEqual(result, { scope: 'shared', revision: 5, changed: true });
  assert.equal(studio.writes.length, 1);
  assert.deepEqual(studio.writes[0]?.where, { id: 'd-shared', revision: 4 }, 'the write is pinned on id and revision');
  assert.deepEqual(studio.writes[0]?.data.doc, next);
  assert.equal(studio.writes[0]?.data.checksum, sha256(next));
  assert.equal(studio.draftRows().find((row) => row.scope === 'shared')?.revision, 5);
});

test('W2: a stale expectedRevision is 409 stale and writes nothing', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    saveTokens(ctxFor(owner, studio), { scope: 'shared' }, { expectedRevision: 3, doc: SHARED_DOC }),
  );

  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale');
  assert.equal(studio.writes.length, 0);
});

test('W2: a stale save of the same content is still 409 stale, not a no-change return', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    saveTokens(ctxFor(owner, studio), { scope: 'shared' }, { expectedRevision: 2, doc: SHARED_DOC }),
  );

  assert.equal(error.reason, 'stale');
  assert.equal(studio.writes.length, 0);
});

test('W3: a first save whose create hits a unique violation is 409 stale and writes nothing', async () => {
  const studio = fakeStudio({ createP2002: true, drafts: [] });
  const error = await errorOf(
    saveTokens(ctxFor(owner, studio), { scope: 'shared' }, { expectedRevision: 0, doc: SHARED_DOC }),
  );

  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale');
  assert.equal(studio.draftRows().length, 0);
});

test('a first save with no row creates revision 1 with a checksum of the saved document', async () => {
  const studio = fakeStudio({ drafts: [] });
  const result = await saveTokens(ctxFor(owner, studio), { scope: 'shared' }, { expectedRevision: 0, doc: SHARED_DOC });

  assert.deepEqual(result, { scope: 'shared', revision: 1, changed: true });
  assert.equal(studio.writes[0]?.op, 'create');
  assert.equal(studio.writes[0]?.data.revision, 1);
  assert.equal(studio.writes[0]?.data.checksum, sha256(SHARED_DOC));
  assert.equal(studio.writes[0]?.data.updatedById, 'm-owner');
});

test('W4: an archived project is 409 project_archived after the lock, with no draft read or write', async () => {
  const studio = fakeStudio();
  const error = await errorOf(
    saveTokens(ctxFor(owner, studio), { scope: 'project', key: 'delta' }, { expectedRevision: 0, doc: ALPHA_DOC }),
  );

  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'project_archived');
  assert.deepEqual(
    studio.reads.map((read) => [read.table, read.op]),
    [
      ['project', 'findUnique'],
      ['project', 'lockProject'],
    ],
  );
  assert.equal(studio.writes.length, 0);
});

test('W5: an unchanged document writes nothing and reports the current revision', async () => {
  const clean = fakeStudio({
    drafts: [{ ...BETA_SEED, doc: BETA_DOC }],
  });
  const same = await saveTokens(ctxFor(member, clean), { scope: 'project', key: 'beta' }, {
    expectedRevision: 3,
    doc: BETA_DOC,
  });
  assert.deepEqual(same, { scope: 'beta', revision: 3, changed: false });
  assert.equal(clean.writes.length, 0);
});

test('W5: an empty save with no row is a no-change return, with no create', async () => {
  const studio = fakeStudio({ drafts: [] });
  const empty: TokenSetDoc = { schemaVersion: 1, values: {} };
  const result = await saveTokens(ctxFor(owner, studio), { scope: 'shared' }, { expectedRevision: 0, doc: empty });

  assert.deepEqual(result, { scope: 'shared', revision: 0, changed: false });
  assert.equal(studio.writes.length, 0);
});

test('W6: a name left out of the body is removed (reset), and the document is replaced, not merged', async () => {
  const studio = fakeStudio();
  const onlyText: TokenSetDoc = { schemaVersion: 1, values: { 'builder-text': { light: '#202020' } } };
  const result = await saveTokens(ctxFor(member, studio), { scope: 'project', key: 'beta' }, {
    expectedRevision: 3,
    doc: onlyText,
  });

  assert.deepEqual(result, { scope: 'beta', revision: 4, changed: true });
  const stored = studio.draftRows().find((row) => row.scope === 'beta');
  assert.deepEqual(stored?.doc, onlyText, 'the accent override is gone');
});

test('orphans are dropped on save: the stored orphan is not in the new document', async () => {
  const studio = fakeStudio();
  const result = await saveTokens(ctxFor(member, studio), { scope: 'project', key: 'beta' }, {
    expectedRevision: 3,
    doc: BETA_DOC,
  });

  assert.equal(result.changed, true, 'an orphan in the stored row is a change');
  const stored = studio.draftRows().find((row) => row.scope === 'beta');
  assert.equal(JSON.stringify(stored?.doc).includes('builder-gone'), false);
  assert.deepEqual(stored?.doc, BETA_DOC);
});

test('the stored project key is the draft scope, not the caller casing', async () => {
  const studio = fakeStudio();
  const result = await saveTokens(ctxFor(member, studio), { scope: 'project', key: 'BETA' }, {
    expectedRevision: 3,
    doc: ALPHA_DOC,
  });

  assert.equal(result.scope, 'beta');
  assert.deepEqual(
    studio.draftRows().map((row) => row.scope).sort(),
    ['beta', 'shared'],
    'no row is written under the caller casing',
  );
  const readWhere = draftReads(studio)[0]?.where as { kind_scope_key: { scope: string } };
  assert.equal(readWhere.kind_scope_key.scope, 'beta');
});

test('a first project save creates the row under the stored key', async () => {
  const studio = fakeStudio();
  const result = await saveTokens(ctxFor(owner, studio), { scope: 'project', key: 'ALPHA' }, {
    expectedRevision: 0,
    doc: ALPHA_DOC,
  });

  assert.deepEqual(result, { scope: 'alpha', revision: 1, changed: true });
  assert.equal(studio.writes[0]?.op, 'create');
  assert.equal(studio.writes[0]?.data.scope, 'alpha');
});

test('a concurrent write between the read and the compare-and-swap is 409 stale and writes nothing', async () => {
  const studio = fakeStudio({ bumpBeforeUpdate: true });
  const error = await errorOf(
    saveTokens(ctxFor(member, studio), { scope: 'project', key: 'beta' }, { expectedRevision: 3, doc: ALPHA_DOC }),
  );

  assert.equal(error.reason, 'stale');
  assert.equal(studio.writes.length, 1, 'the update was attempted under the pinned revision');
  const stored = studio.draftRows().find((row) => row.scope === 'beta');
  assert.equal(stored?.revision, 4, 'the other writer’s revision stands');
  assert.deepEqual(stored?.doc, BETA_SEED.doc, 'the stale save wrote no content');
});

test('an owner save is allowed on an active project and bumps its revision by one', async () => {
  const studio = fakeStudio();
  const result = await saveTokens(ctxFor(owner, studio), { scope: 'project', key: 'beta' }, {
    expectedRevision: 3,
    doc: ALPHA_DOC,
  });

  assert.deepEqual(result, { scope: 'beta', revision: 4, changed: true });
});

// S4 P7 fix. The stored row is at revision 4 (ALPHA_DOC) when this save's first read happens. A save that
// began before that commit sends the old document at the old revision. A plain read sees the snapshot
// (revision 3, BETA_DOC, equal to the sent document) and would return "no change"; the locking read sees 4.
test('a save that began before the lock holder committed: the old document at the old revision is 409 stale', async () => {
  const studio = fakeStudio({
    drafts: [{ ...BETA_SEED, doc: BETA_DOC, revision: 3 }],
    commitBeforeFirstRead: { id: 'd-beta', doc: ALPHA_DOC },
  });
  const error = await errorOf(
    saveTokens(ctxFor(member, studio), { scope: 'project', key: 'beta' }, { expectedRevision: 3, doc: BETA_DOC }),
  );

  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale', 'not a no-change return');
  assert.equal(studio.writes.length, 0);
  const stored = studio.draftRows().find((row) => row.scope === 'beta');
  assert.equal(stored?.revision, 4, 'the other writer’s revision stands');
  assert.deepEqual(stored?.doc, ALPHA_DOC, 'the stale save wrote no content');
});

test('a shared save that began before another commit: the old document at the old revision is 409 stale', async () => {
  const studio = fakeStudio({ commitBeforeFirstRead: { id: 'd-shared', doc: BETA_DOC } });
  const error = await errorOf(
    saveTokens(ctxFor(owner, studio), { scope: 'shared' }, { expectedRevision: 4, doc: SHARED_DOC }),
  );

  assert.equal(error.code, 'CONFLICT');
  assert.equal(error.reason, 'stale', 'not a no-change return');
  assert.equal(studio.writes.length, 0);
  const stored = studio.draftRows().find((row) => row.scope === 'shared');
  assert.equal(stored?.revision, 5);
  assert.deepEqual(stored?.doc, BETA_DOC);
});

test('a save at the current revision after another commit still writes, pinned to that revision', async () => {
  const studio = fakeStudio({
    drafts: [{ ...BETA_SEED, doc: BETA_DOC, revision: 3 }],
    commitBeforeFirstRead: { id: 'd-beta', doc: ALPHA_DOC },
  });
  const result = await saveTokens(ctxFor(member, studio), { scope: 'project', key: 'beta' }, {
    expectedRevision: 4,
    doc: BETA_DOC,
  });

  assert.deepEqual(result, { scope: 'beta', revision: 5, changed: true });
  assert.deepEqual(studio.writes[0]?.where, { id: 'd-beta', revision: 4 });
  assert.deepEqual(studio.draftRows().find((row) => row.scope === 'beta')?.doc, BETA_DOC);
});

test('an unchanged document at the current revision is a no-change return at that revision, with no write', async () => {
  const studio = fakeStudio({
    drafts: [{ ...BETA_SEED, doc: BETA_DOC, revision: 3 }],
    commitBeforeFirstRead: { id: 'd-beta', doc: ALPHA_DOC },
  });
  const result = await saveTokens(ctxFor(member, studio), { scope: 'project', key: 'beta' }, {
    expectedRevision: 4,
    doc: ALPHA_DOC,
  });

  assert.deepEqual(result, { scope: 'beta', revision: 4, changed: false });
  assert.equal(studio.writes.length, 0);
});

test('lock order: the project row, then the draft row, both as current reads; shared locks only the draft row', async () => {
  const project = fakeStudio();
  await saveTokens(ctxFor(owner, project), { scope: 'project', key: 'beta' }, { expectedRevision: 3, doc: ALPHA_DOC });
  assert.deepEqual(
    project.reads.map((read) => [read.table, read.op]),
    [
      ['project', 'findUnique'],
      ['project', 'lockProject'],
      ['draft', 'lockDraft'],
    ],
  );

  const shared = fakeStudio();
  await saveTokens(ctxFor(owner, shared), { scope: 'shared' }, { expectedRevision: 4, doc: SHARED_DOC });
  assert.deepEqual(shared.reads.map((read) => [read.table, read.op]), [['draft', 'lockDraft']]);
});
