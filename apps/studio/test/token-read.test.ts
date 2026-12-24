import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { readTokens } from '../src/server/tokens/read-tokens.ts';

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;
type Order = Record<string, 'asc' | 'desc'>;
type Read = { table: 'project' | 'draft'; op: 'findUnique' | 'findMany'; where: Where };

type ProjectRow = { id: string; key: string; status: 'active' | 'archived' };
type DraftRow = { kind: string; key: string; scope: string; doc: unknown; revision: number };
type Seed = { projects: ProjectRow[]; drafts: DraftRow[] };

// A stored override that breaks the light text pair against the white surface (contrast block).
const FAILING_TEXT = '#fefefe';
const BETA_ACCENT = '#1d4ed8';

const PROJECTS: ProjectRow[] = [
  { id: 'p-alpha', key: 'alpha', status: 'active' },
  { id: 'p-beta', key: 'beta', status: 'active' },
  { id: 'p-gamma', key: 'gamma', status: 'active' },
  { id: 'p-delta', key: 'delta', status: 'archived' },
];

// Shared is revision 4. alpha has no row. beta has a dirty row (orphan, wrong type, valid accent).
// gamma is unassigned to the member and breaks the text pair. delta is archived and breaks it too.
const DRAFTS: DraftRow[] = [
  {
    kind: 'tokens',
    key: 'default',
    scope: 'shared',
    revision: 4,
    doc: { schemaVersion: 1, values: { 'builder-text': { light: '#101010' } } },
  },
  {
    kind: 'tokens',
    key: 'default',
    scope: 'beta',
    revision: 3,
    doc: {
      schemaVersion: 1,
      values: {
        'builder-gone': { light: '#000000' },
        'builder-space-1': { light: '#ffffff' },
        'builder-accent': { light: BETA_ACCENT },
      },
    },
  },
  {
    kind: 'tokens',
    key: 'default',
    scope: 'gamma',
    revision: 1,
    doc: { schemaVersion: 1, values: { 'builder-text': { light: FAILING_TEXT } } },
  },
  {
    kind: 'tokens',
    key: 'default',
    scope: 'delta',
    revision: 2,
    doc: { schemaVersion: 1, values: { 'builder-text': { light: FAILING_TEXT } } },
  },
];

// Equality, `in`, and `status`/`id`/`key` shapes only. Any other operator throws, so a new query shape
// in the service fails here instead of being silently ignored.
function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([field, condition]) => {
    const value = row[field];
    if (typeof condition === 'object' && condition !== null) {
      const operators = condition as { in?: unknown[] };
      if (Array.isArray(operators.in)) return operators.in.includes(value);
      throw new Error(`fake db: unsupported operator on ${field}`);
    }
    return value === condition;
  });
}

function sortByKey(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => {
    const x = String(a.key);
    const y = String(b.key);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

function pick(row: Row, select: Record<string, boolean>): Row {
  const out: Row = {};
  for (const field of Object.keys(select)) out[field] = row[field];
  return out;
}

// The real key column is case-insensitive (TiDB collation), so `caseInsensitiveKey` lets a key match by case only.
function keyMatches(project: Row, where: Where, caseInsensitiveKey: boolean): boolean {
  if (caseInsensitiveKey && typeof where.key === 'string') {
    return String(project.key).toLowerCase() === where.key.toLowerCase();
  }
  return matches(project, where);
}

// Every read is recorded with a copy of its `where`, so a test can check the exact query the service sent.
function fakeStudio(seed: Seed, options: { caseInsensitiveKey?: boolean } = {}) {
  const projects: Row[] = seed.projects.map((row) => ({ ...row }));
  const drafts: Row[] = seed.drafts.map((row) => ({ ...row }));
  const reads: Read[] = [];

  const db = {
    project: {
      findUnique: async (args: { where: Where; select: Record<string, boolean> }) => {
        reads.push({ table: 'project', op: 'findUnique', where: structuredClone(args.where) });
        const row = projects.find((project) => keyMatches(project, args.where, options.caseInsensitiveKey === true));
        return row === undefined ? null : pick(row, args.select);
      },
      findMany: async (args: { where: Where; orderBy: Order; select: Record<string, boolean> }) => {
        reads.push({ table: 'project', op: 'findMany', where: structuredClone(args.where) });
        return sortByKey(projects.filter((project) => matches(project, args.where))).map((row) =>
          pick(row, args.select),
        );
      },
    },
    draft: {
      findMany: async (args: { where: Where; select: Record<string, boolean> }) => {
        reads.push({ table: 'draft', op: 'findMany', where: structuredClone(args.where) });
        return drafts.filter((draft) => matches(draft, args.where)).map((row) => pick(row, args.select));
      },
    },
  };

  return { db: db as unknown as StudioDb, reads };
}

type FakeStudio = ReturnType<typeof fakeStudio>;

function ctxFor(actor: AuthenticatedActor, studio: FakeStudio): ServiceCtx {
  return {
    db: studio.db,
    actor,
    requestId: 'req-1',
    clientIp: null,
    releases: releasePort,
  };
}

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const member: AuthenticatedActor = {
  memberId: 'm-member',
  role: 'member',
  projects: { 'p-alpha': 'viewer', 'p-beta': 'editor', 'p-delta': 'viewer' },
};
const unassigned: AuthenticatedActor = { memberId: 'm-none', role: 'member', projects: {} };

function draftReads(reads: Read[]): Read[] {
  return reads.filter((read) => read.table === 'draft');
}

// The `in` list of the scope filter, or undefined when the query has no scope filter at all.
function scopesOf(read: Read): unknown {
  const scope = read.where.scope as { in?: unknown } | undefined;
  return scope?.in;
}

async function errorOf(promise: Promise<unknown>): Promise<StudioHandlerError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof StudioHandlerError, 'expected a StudioHandlerError');
    return error;
  }
  assert.fail('expected the read to throw');
}

function errorShape(error: StudioHandlerError): Record<string, unknown> {
  return { name: error.name, code: error.code, reason: error.reason, message: error.message };
}

test('R1: a member sees the shared contrast of assigned, active projects only, and no other override', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS });
  const view = await readTokens(ctxFor(member, studio), { scope: 'shared' });

  assert.deepEqual(
    view.contrast.map((entry) => entry.scope),
    ['shared', 'alpha', 'beta'],
  );
  assert.equal(JSON.stringify(view).includes(FAILING_TEXT), false, 'an unassigned or archived override leaked');
  assert.equal(JSON.stringify(view).includes('gamma'), false, 'an unassigned project key leaked');
  assert.equal(JSON.stringify(view).includes('delta'), false, 'an archived project key leaked');

  // The query names only the visible scopes, so the others are never loaded.
  const [read] = draftReads(studio.reads);
  assert.ok(read !== undefined);
  assert.deepEqual(scopesOf(read), ['shared', 'alpha', 'beta']);
});

test('R1: an owner sees every active project in the shared contrast and never an archived one', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS });
  const view = await readTokens(ctxFor(owner, studio), { scope: 'shared' });

  assert.deepEqual(
    view.contrast.map((entry) => entry.scope),
    ['shared', 'alpha', 'beta', 'gamma'],
  );
  const [read] = draftReads(studio.reads);
  assert.ok(read !== undefined);
  assert.deepEqual(scopesOf(read), ['shared', 'alpha', 'beta', 'gamma']);
});

test('R1: a member reads an assigned project in either role, and the project view carries that project only', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS });
  const viewer = await readTokens(ctxFor(member, studio), { scope: 'project', key: 'alpha' });
  const editor = await readTokens(ctxFor(member, studio), { scope: 'project', key: 'beta' });

  assert.equal(viewer.scope, 'alpha');
  assert.deepEqual(
    viewer.contrast.map((entry) => entry.scope),
    ['alpha'],
  );
  assert.equal(editor.scope, 'beta');
  assert.equal(JSON.stringify(viewer).includes(BETA_ACCENT), false, 'another project override leaked');

  const [first, second] = draftReads(studio.reads);
  assert.ok(first !== undefined && second !== undefined);
  assert.deepEqual(scopesOf(first), ['shared', 'alpha']);
  assert.deepEqual(scopesOf(second), ['shared', 'beta']);
});

test('R1: an unassigned project and an unknown key give the same NOT_FOUND after the same single read', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS });

  const unassignedError = await errorOf(readTokens(ctxFor(member, studio), { scope: 'project', key: 'gamma' }));
  const unknownError = await errorOf(readTokens(ctxFor(member, studio), { scope: 'project', key: 'no-such' }));

  assert.deepEqual(errorShape(unassignedError), errorShape(unknownError));
  assert.equal(unassignedError.code, 'NOT_FOUND');
  assert.equal(unassignedError.reason, null);
  assert.deepEqual(
    studio.reads.map((read) => [read.table, read.op]),
    [
      ['project', 'findUnique'],
      ['project', 'findUnique'],
    ],
    'no token row is read for a denied or unknown key',
  );
});

test('R1: a member with no assignment gets NOT_FOUND for the shared view before any read', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS });
  const error = await errorOf(readTokens(ctxFor(unassigned, studio), { scope: 'shared' }));

  assert.equal(error.code, 'NOT_FOUND');
  assert.equal(studio.reads.length, 0);
});

test('R2: an archived project is left out of the shared contrast but its assignee can still read its own view', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS });
  const sharedOwner = await readTokens(ctxFor(owner, studio), { scope: 'shared' });
  const sharedMember = await readTokens(ctxFor(member, studio), { scope: 'shared' });

  assert.equal(sharedOwner.contrast.some((entry) => entry.scope === 'delta'), false);
  assert.equal(sharedMember.contrast.some((entry) => entry.scope === 'delta'), false);

  const archived = await readTokens(ctxFor(member, studio), { scope: 'project', key: 'delta' });
  const failing = archived.contrast[0]?.light ?? [];
  assert.ok(failing.some((issue) => issue.pair.fg === 'builder-text' && issue.severity === 'block'));
});

test('R3: a missing row is revision 0 with an empty override and resolves to the package defaults', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: [] });
  const shared = await readTokens(ctxFor(owner, studio), { scope: 'shared' });
  const project = await readTokens(ctxFor(owner, studio), { scope: 'project', key: 'alpha' });

  assert.equal(shared.revision, 0);
  assert.deepEqual(shared.shared, { schemaVersion: 1, values: {} });
  assert.deepEqual(shared.orphans, []);
  assert.deepEqual(shared.invalid, []);
  assert.deepEqual(shared.resolved, shared.packageDefaults);

  assert.equal(project.revision, 0);
  assert.deepEqual(project.override, { schemaVersion: 1, values: {} });
  assert.deepEqual(project.resolved, project.packageDefaults);
});

test('R3: each view reports the stored revision of the document it edits', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS });
  const shared = await readTokens(ctxFor(owner, studio), { scope: 'shared' });
  const beta = await readTokens(ctxFor(member, studio), { scope: 'project', key: 'beta' });
  const alpha = await readTokens(ctxFor(member, studio), { scope: 'project', key: 'alpha' });

  assert.equal(shared.revision, 4);
  assert.equal(beta.revision, 3);
  assert.equal(alpha.revision, 0);
});

test('orphans and invalid names of the edited document are listed, and nothing throws', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS });
  const beta = await readTokens(ctxFor(member, studio), { scope: 'project', key: 'beta' });

  assert.deepEqual(beta.orphans, ['builder-gone']);
  assert.deepEqual(beta.invalid, ['builder-space-1']);
  assert.deepEqual(beta.override?.values, { 'builder-accent': { light: BETA_ACCENT } });
  assert.equal(beta.resolved['builder-accent']?.light, BETA_ACCENT);
});

test('contrast is computed per project from its own override, so a failing pair lands in that project only', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS });
  const view = await readTokens(ctxFor(owner, studio), { scope: 'shared' });
  const byScope = new Map(view.contrast.map((entry) => [entry.scope, entry]));

  assert.deepEqual(byScope.get('shared')?.light, []);
  assert.deepEqual(byScope.get('alpha')?.light, []);
  assert.ok(byScope.get('gamma')?.light.some((issue) => issue.pair.fg === 'builder-text'));
});

test('P6 follow-up: a key that matches a project only by case reads and scopes under the stored key', async () => {
  // The caller sends `BETA`; the stored key is `beta`. Draft lookup, scope and contrast all use `beta`.
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS }, { caseInsensitiveKey: true });
  const view = await readTokens(ctxFor(member, studio), { scope: 'project', key: 'BETA' });

  assert.equal(view.scope, 'beta');
  assert.deepEqual(
    view.contrast.map((entry) => entry.scope),
    ['beta'],
  );
  assert.equal(view.revision, 3);
  assert.deepEqual(view.override?.values, { 'builder-accent': { light: BETA_ACCENT } });
  const [read] = draftReads(studio.reads);
  assert.ok(read !== undefined);
  assert.deepEqual(scopesOf(read), ['shared', 'beta']);
});

test('every token read is scoped to the fixed kind and key', async () => {
  const studio = fakeStudio({ projects: PROJECTS, drafts: DRAFTS });
  await readTokens(ctxFor(owner, studio), { scope: 'shared' });
  await readTokens(ctxFor(member, studio), { scope: 'project', key: 'alpha' });

  const reads = draftReads(studio.reads);
  assert.equal(reads.length, 2);
  for (const read of reads) {
    assert.equal(read.where.kind, 'tokens');
    assert.equal(read.where.key, 'default');
  }
});
