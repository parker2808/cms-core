import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { getProject, listChannels, listProjects } from '../src/server/projects/read-projects.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';

const NOW = new Date('2026-12-23T00:00:00Z');
const MINUTE = 60_000;
const BASE = Date.UTC(2026, 11, 1);
const PROJECT_COUNT = 60;

type Row = Record<string, unknown>;
type Order = Record<string, 'asc' | 'desc'> | Array<Record<string, 'asc' | 'desc'>>;

type ProjectRow = {
  id: string;
  key: string;
  name: string;
  note: string | null;
  packageVersion: string | null;
  imageHosts: unknown;
  status: 'active' | 'archived';
  archivedAt: Date | null;
};

type ChannelRow = {
  id: string;
  projectId: string;
  name: string;
  policy: string;
  releaseId: string | null;
  revision: number;
  sortOrder: number;
};

type MoveRow = {
  id: string;
  at: Date;
  projectKey: string;
  channelName: string;
  fromRelease: string | null;
  toRelease: string | null;
  reason: string;
};

// Equality, `in` and `gt`: the only `where` shapes the S3 P9 services send.
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([field, condition]) => {
    const value = row[field];
    if (typeof condition === 'object' && condition !== null) {
      const operators = condition as { in?: unknown[]; gt?: string };
      if (operators.in !== undefined) return operators.in.includes(value);
      if (operators.gt !== undefined) return typeof value === 'string' && value > operators.gt;
    }
    return value === condition;
  });
}

function compare(a: unknown, b: unknown): number {
  const x = a instanceof Date ? a.getTime() : (a as string | number);
  const y = b instanceof Date ? b.getTime() : (b as string | number);
  if (x === y) return 0;
  return x < y ? -1 : 1;
}

function sortRows(rows: Row[], orderBy: Order): Row[] {
  const entries = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const entry of entries) {
      for (const [field, direction] of Object.entries(entry)) {
        const c = compare(a[field], b[field]);
        if (c !== 0) return direction === 'asc' ? c : -c;
      }
    }
    return 0;
  });
}

function pick(row: Row, select: Record<string, boolean>): Row {
  const out: Row = {};
  for (const field of Object.keys(select)) out[field] = row[field];
  return out;
}

type Seed = { projects: ProjectRow[]; channels?: ChannelRow[]; moves?: MoveRow[] };

// Every table is an array of plain rows. Reads are recorded so G5 can compare read sequences.
function fakeStudio(seed: Seed) {
  const projects: Row[] = seed.projects.map((row) => ({ ...row }));
  const channels: Row[] = (seed.channels ?? []).map((row) => ({ ...row }));
  const moves: Row[] = (seed.moves ?? []).map((row) => ({ ...row }));
  const reads: string[] = [];

  const db = {
    project: {
      findUnique: async (args: { where: Row; select: Record<string, boolean> }) => {
        reads.push('project.findUnique');
        const row = projects.find((project) => matches(project, args.where));
        return row === undefined ? null : pick(row, args.select);
      },
      findMany: async (args: { where: Row; orderBy: Order; take: number; select: Record<string, boolean> }) => {
        reads.push('project.findMany');
        return sortRows(projects.filter((p) => matches(p, args.where)), args.orderBy)
          .slice(0, args.take)
          .map((row) => pick(row, args.select));
      },
    },
    channel: {
      findMany: async (args: { where: Row; orderBy: Order; select: Record<string, boolean> }) => {
        reads.push('channel.findMany');
        return sortRows(channels.filter((c) => matches(c, args.where)), args.orderBy).map((row) =>
          pick(row, args.select),
        );
      },
    },
    channelMove: {
      findMany: async (args: { where: Row; orderBy: Order; take: number; select: Record<string, boolean> }) => {
        reads.push('channelMove.findMany');
        return sortRows(moves.filter((m) => matches(m, args.where)), args.orderBy)
          .slice(0, args.take)
          .map((row) => pick(row, args.select));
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
    now: () => NOW,
  };
}

/** Row `n` (1 to 60): key `site-nn`; every fourth project is archived; members are assigned unless n is a multiple of 3. */
function isMemberVisible(n: number): boolean {
  return n % 3 !== 0;
}

function seedProjects(): ProjectRow[] {
  return Array.from({ length: PROJECT_COUNT }, (_, index) => {
    const n = index + 1;
    const archived = n % 4 === 0;
    return {
      id: `pid-${n}`,
      key: `site-${String(n).padStart(2, '0')}`,
      name: `Site ${n}`,
      note: null,
      packageVersion: null,
      imageHosts: [],
      status: archived ? 'archived' : 'active',
      archivedAt: archived ? NOW : null,
    };
  });
}

function assignmentsFor(predicate: (n: number) => boolean): Record<string, 'viewer' | 'editor'> {
  const out: Record<string, 'viewer' | 'editor'> = {};
  for (let n = 1; n <= PROJECT_COUNT; n += 1) {
    if (predicate(n)) out[`pid-${n}`] = 'viewer';
  }
  return out;
}

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const member: AuthenticatedActor = {
  memberId: 'm-member',
  role: 'member',
  projects: assignmentsFor(isMemberVisible),
};
const unassigned: AuthenticatedActor = { memberId: 'm-none', role: 'member', projects: {} };

function keyOf(n: number): string {
  return `site-${String(n).padStart(2, '0')}`;
}

function allKeys(): string[] {
  return Array.from({ length: PROJECT_COUNT }, (_, index) => keyOf(index + 1));
}

function visibleKeys(): string[] {
  return allKeys().filter((_, index) => isMemberVisible(index + 1));
}

/** Element at `index`; fails the test when missing, so callers get a non-optional value. */
function at<T>(rows: readonly T[], index: number): T {
  const row = rows[index];
  assert.ok(row !== undefined, `missing row ${index}`);
  return row;
}

function move(id: string, projectKey: string, slot: number, toRelease: string): MoveRow {
  return {
    id,
    at: new Date(BASE + slot * MINUTE),
    projectKey,
    channelName: 'production',
    fromRelease: null,
    toRelease,
    reason: 'manual',
  };
}

// site-01 and site-02 moves alternate in time, so an unfiltered query would mix them in the newest 20.
function seedMoves(): MoveRow[] {
  const rows: MoveRow[] = [];
  for (let i = 0; i < 24; i += 1) {
    rows.push(move(`mv-a-${i}`, 'site-01', 2 * i, `rel-a-${i}`));
    rows.push(move(`mv-b-${i}`, 'site-02', 2 * i + 1, `rel-b-${i}`));
  }
  return rows;
}

function seedChannels(): ChannelRow[] {
  return [
    { id: 'ch-1-prod', projectId: 'pid-1', name: 'production', policy: 'latest', releaseId: 'rel-a-23', revision: 3, sortOrder: 0 },
    { id: 'ch-1-stage', projectId: 'pid-1', name: 'staging', policy: 'pinned', releaseId: 'rel-a-5', revision: 1, sortOrder: 0 },
    { id: 'ch-2-prod', projectId: 'pid-2', name: 'production', policy: 'latest', releaseId: 'rel-b-23', revision: 2, sortOrder: 0 },
  ];
}

type Failure = { name: string; code: string; reason: string | null; message: string };

async function failureOf(run: () => Promise<unknown>): Promise<Failure> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof StudioHandlerError, 'expected a StudioHandlerError');
    return { name: error.name, code: error.code, reason: error.reason, message: error.message };
  }
  assert.fail('expected a rejection');
}

test('G1: a member sees only assigned projects, 25 per page ordered by key, with the next page after the last key', async () => {
  const studio = fakeStudio({ projects: seedProjects() });
  const visible = visibleKeys();
  assert.equal(visible.length, 40);

  const first = await listProjects(ctxFor(member, studio));
  assert.deepEqual(first.projects.map((p) => p.key), visible.slice(0, 25));
  assert.equal(first.nextCursor, at(visible, 24));

  const second = await listProjects(ctxFor(member, studio), { cursor: first.nextCursor ?? undefined });
  assert.deepEqual(second.projects.map((p) => p.key), visible.slice(25));
  assert.equal(second.nextCursor, null);

  // A member with no assignment gets an empty page, not an error.
  assert.deepEqual(await listProjects(ctxFor(unassigned, studio)), { projects: [], nextCursor: null });
});

test('G2: the owner sees every project in key order over three pages (25, 25, 10)', async () => {
  const studio = fakeStudio({ projects: seedProjects() });
  const keys = allKeys();

  const p1 = await listProjects(ctxFor(owner, studio));
  assert.deepEqual(p1.projects.map((p) => p.key), keys.slice(0, 25));
  assert.equal(p1.nextCursor, keyOf(25));

  const p2 = await listProjects(ctxFor(owner, studio), { cursor: keyOf(25) });
  assert.deepEqual(p2.projects.map((p) => p.key), keys.slice(25, 50));
  assert.equal(p2.nextCursor, keyOf(50));

  const p3 = await listProjects(ctxFor(owner, studio), { cursor: keyOf(50) });
  assert.deepEqual(p3.projects.map((p) => p.key), keys.slice(50));
  assert.equal(p3.nextCursor, null);
});

test('G3: the status filter returns only that status, with paging still applied (owner archived; member active)', async () => {
  const studio = fakeStudio({ projects: seedProjects() });

  const archived = await listProjects(ctxFor(owner, studio), { status: 'archived' });
  const archivedKeys = allKeys().filter((_, index) => (index + 1) % 4 === 0);
  assert.equal(archivedKeys.length, 15);
  assert.deepEqual(archived.projects.map((p) => p.key), archivedKeys);
  assert.ok(archived.projects.every((p) => p.status === 'archived'));
  assert.equal(archived.nextCursor, null);

  // Member: assigned AND active. 30 rows, so the first page is 25 and the next holds 5.
  const activeVisible = allKeys().filter((_, index) => isMemberVisible(index + 1) && (index + 1) % 4 !== 0);
  assert.equal(activeVisible.length, 30);
  const p1 = await listProjects(ctxFor(member, studio), { status: 'active' });
  assert.deepEqual(p1.projects.map((p) => p.key), activeVisible.slice(0, 25));
  assert.equal(p1.nextCursor, at(activeVisible, 24));
  const p2 = await listProjects(ctxFor(member, studio), { status: 'active', cursor: p1.nextCursor ?? undefined });
  assert.deepEqual(p2.projects.map((p) => p.key), activeVisible.slice(25));
  assert.equal(p2.nextCursor, null);
});

test('G4: channel view lists the project channels and only its own last 20 moves, newest first', async () => {
  const studio = fakeStudio({ projects: seedProjects(), channels: seedChannels(), moves: seedMoves() });
  const expectedMoves = Array.from({ length: 20 }, (_, k) => `rel-a-${23 - k}`);

  const asOwner = await listChannels(ctxFor(owner, studio), 'site-01');
  assert.deepEqual(asOwner.channels, [
    { name: 'production', policy: 'latest', releaseId: 'rel-a-23', revision: 3 },
    { name: 'staging', policy: 'pinned', releaseId: 'rel-a-5', revision: 1 },
  ]);
  assert.deepEqual(asOwner.moves.map((m) => m.toRelease), expectedMoves);
  assert.ok(asOwner.moves.every((m) => m.channelName === 'production'));

  // An assigned member gets the same history.
  const asMember = await listChannels(ctxFor(member, studio), 'site-01');
  assert.deepEqual(asMember.moves.map((m) => m.toRelease), expectedMoves);

  // The other project's history is its own: site-02 shows only rel-b values.
  const other = await listChannels(ctxFor(owner, studio), 'site-02');
  assert.deepEqual(other.moves.map((m) => m.toRelease), Array.from({ length: 20 }, (_, k) => `rel-b-${23 - k}`));
});

test('G5: an unassigned member and an unknown key get the same NOT_FOUND from both services, after the same single read', async () => {
  const studio = fakeStudio({ projects: seedProjects(), channels: seedChannels(), moves: seedMoves() });
  const denied = 'site-03'; // multiple of 3: not assigned to `member`
  const unknown = 'site-99';

  async function trace(run: () => Promise<unknown>) {
    studio.reads.splice(0);
    const failure = await failureOf(run);
    return { failure, reads: [...studio.reads] };
  }

  for (const service of [getProject, listChannels]) {
    const asDenied = await trace(() => service(ctxFor(member, studio), denied));
    const asUnknown = await trace(() => service(ctxFor(member, studio), unknown));
    assert.deepEqual(asDenied, asUnknown);
    assert.deepEqual(asUnknown.reads, ['project.findUnique']);
    assert.deepEqual(asUnknown.failure, { name: 'StudioHandlerError', code: 'NOT_FOUND', reason: null, message: 'NOT_FOUND' });

    // The owner also gets the same 404 for an unknown key.
    const ownerUnknown = await trace(() => service(ctxFor(owner, studio), unknown));
    assert.deepEqual(ownerUnknown, asUnknown);
  }

  // Control: an assigned project reads fine through both services.
  const readable = await getProject(ctxFor(member, studio), 'site-01');
  assert.equal(readable.key, 'site-01');
  assert.equal(readable.name, 'Site 1');
  assert.deepEqual(await failureOf(() => listChannels(ctxFor(unassigned, studio), 'site-01')), {
    name: 'StudioHandlerError',
    code: 'NOT_FOUND',
    reason: null,
    message: 'NOT_FOUND',
  });
});
