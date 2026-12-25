import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import { releasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import {
  archiveProject,
  type ProjectUpdateBody,
  restoreProject,
  updateProject,
} from '../src/server/projects/update-project.ts';

const NOW = new Date('2026-12-23T00:00:00Z');

type ProjectRow = {
  id: string;
  key: string;
  name: string;
  note: string | null;
  packageVersion: string | null;
  imageHosts: string[];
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
};

type Write = { model: string; op: string; where?: Record<string, unknown>; data?: Record<string, unknown> };

type Seed = { projects?: ProjectRow[]; channels?: ChannelRow[] };

function alpha(overrides: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id: 'p-alpha',
    key: 'alpha',
    name: 'Alpha',
    note: 'Note',
    packageVersion: '1.0.0',
    imageHosts: [],
    status: 'active',
    archivedAt: null,
    ...overrides,
  };
}

function standardChannels(): ChannelRow[] {
  return [
    { id: 'c-prod', projectId: 'p-alpha', name: 'production', policy: 'latest', releaseId: 'r-1', revision: 4 },
    { id: 'c-stage', projectId: 'p-alpha', name: 'staging', policy: 'pinned', releaseId: 'r-0', revision: 2 },
  ];
}

// Fake studio. Writes inside $transaction are buffered and kept, and applied to the in-memory
// rows, only when the callback resolves, so a throw discards them. Records lock order and reads.
function fakeStudio(seed: Seed = {}) {
  const projects: ProjectRow[] = (seed.projects ?? [alpha()]).map((row) => ({ ...row }));
  const channels: ChannelRow[] = (seed.channels ?? standardChannels()).map((row) => ({ ...row }));
  const committed: Write[] = [];
  const reads: string[] = [];
  const locks: string[] = [];
  const txOptions: unknown[] = [];
  let auditSeq = 0;

  const db = {
    project: {
      findUnique: async () => {
        reads.push('db.project.findUnique');
        throw new Error('read before can()');
      },
    },
    channel: {
      findMany: async () => {
        reads.push('db.channel.findMany');
        throw new Error('read before can()');
      },
    },
    auditLog: {
      create: async () => {
        throw new Error('audit outside a transaction');
      },
    },
    $transaction: async (fn: (tx: StudioTx) => Promise<unknown>, opts?: unknown) => {
      txOptions.push(opts);
      const pending: Write[] = [];
      const applied: Array<() => void> = [];
      const tx = {
        lockProject: async (key: string) => {
          reads.push('tx.lockProject');
          locks.push(key);
          const row = projects.find((project) => project.key === key);
          if (!row) return null;
          return {
            project: { id: row.id, key: row.key, name: row.name, status: row.status, archivedAt: row.archivedAt },
            channels: channels.filter((channel) => channel.projectId === row.id).map((channel) => ({ ...channel })),
          };
        },
        project: {
          findUnique: async () => {
            reads.push('tx.project.findUnique');
            throw new Error('lifecycle decides from the locked row');
          },
          update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
            pending.push({ model: 'project', op: 'update', where: args.where, data: args.data });
            applied.push(() => {
              const row = projects.find((project) => project.id === args.where.id);
              if (row) Object.assign(row, args.data);
            });
            return { id: args.where.id };
          },
        },
        channel: {
          create: async (args: { data: Record<string, unknown> }) => {
            pending.push({ model: 'channel', op: 'create', data: args.data });
            return { id: 'c-new' };
          },
          updateMany: async (args: { data: Record<string, unknown> }) => {
            pending.push({ model: 'channel', op: 'updateMany', data: args.data });
            return { count: 0 };
          },
          deleteMany: async (args: { where: Record<string, unknown> }) => {
            pending.push({ model: 'channel', op: 'deleteMany', where: args.where });
            return { count: 0 };
          },
        },
        channelMove: {
          create: async (args: { data: Record<string, unknown> }) => {
            pending.push({ model: 'channelMove', op: 'create', data: args.data });
            return { id: 'm-new' };
          },
        },
        auditLog: {
          create: async (args: { data: Record<string, unknown> }) => {
            auditSeq += 1;
            pending.push({ model: 'auditLog', op: 'create', data: args.data });
            return { id: `a-${auditSeq}` };
          },
        },
        auditIp: {
          create: async () => {
            throw new Error('auditIp not expected: clientIp is null');
          },
        },
      };
      const result = await fn(tx as unknown as StudioTx);
      committed.push(...pending);
      for (const apply of applied) apply();
      return result;
    },
  };

  return { db: db as unknown as StudioDb, committed, reads, locks, txOptions, projects, channels };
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

function projectWrites(studio: FakeStudio): Write[] {
  return studio.committed.filter((write) => write.model === 'project');
}

function auditWrites(studio: FakeStudio): Record<string, unknown>[] {
  return studio.committed
    .filter((write) => write.model === 'auditLog')
    .map((write) => write.data as Record<string, unknown>);
}

/** Row at `index`; fails the test when the row is missing, so callers get a non-optional value. */
function nth<T>(rows: readonly T[], index: number): T {
  const row = rows[index];
  assert.ok(row !== undefined, `missing row ${index}`);
  return row;
}

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const member: AuthenticatedActor = { memberId: 'm-member', role: 'member', projects: {} };
const editor: AuthenticatedActor = {
  memberId: 'm-editor',
  role: 'member',
  projects: { 'p-alpha': 'editor' },
};

function isStudioError(code: string, reason: string | null) {
  return (error: unknown): boolean =>
    error instanceof StudioHandlerError && error.code === code && error.reason === reason;
}

test('L1: PATCH writes only the named fields; the audit meta lists field names, never values; an archived project can still be updated (DP)', async () => {
  const studio = fakeStudio();
  // Hostile extra fields: the service copies named fields only, so none reach the write.
  const hostile = {
    name: 'Alpha Two',
    note: null,
    id: 'p-hostile',
    status: 'archived',
    createdById: 'm-hostile',
  } as unknown as ProjectUpdateBody;
  assert.deepEqual(await updateProject(ctxFor(owner, studio), 'alpha', hostile), { key: 'alpha' });

  assert.deepEqual(studio.locks, ['alpha']);
  assert.deepEqual(projectWrites(studio).map((write) => write.data), [{ name: 'Alpha Two', note: null }]);
  assert.deepEqual(nth(projectWrites(studio), 0).where, { id: 'p-alpha' });
  const audit = nth(auditWrites(studio), 0);
  assert.equal(audit.action, 'project.update');
  assert.equal(audit.actorId, 'm-owner');
  assert.equal(audit.projectId, 'p-alpha');
  assert.equal(audit.targetId, 'p-alpha');
  assert.deepEqual(audit.meta, { fields: 'name,note' });
  assert.equal(JSON.stringify(audit).includes('Alpha Two'), false);

  // Second PATCH names two more fields; the image host value stays out of the audit row.
  await updateProject(ctxFor(owner, studio), 'alpha', { packageVersion: '2.0.0', imageHosts: ['cdn.example.com'] });
  assert.deepEqual(nth(projectWrites(studio), 1).data, { packageVersion: '2.0.0', imageHosts: ['cdn.example.com'] });
  const second = nth(auditWrites(studio), 1);
  assert.deepEqual(second.meta, { fields: 'packageVersion,imageHosts' });
  assert.equal(JSON.stringify(second).includes('cdn.example.com'), false);

  // An empty body writes nothing.
  const before = studio.committed.length;
  assert.deepEqual(await updateProject(ctxFor(owner, studio), 'alpha', {}), { key: 'alpha' });
  assert.equal(studio.committed.length, before);

  // Update on an archived project is allowed (DP).
  const archived = fakeStudio({ projects: [alpha({ status: 'archived', archivedAt: NOW })] });
  await updateProject(ctxFor(owner, archived), 'alpha', { name: 'Renamed' });
  assert.equal(projectWrites(archived).length, 1);
});

test('L2: archive with a confirm key that differs from the key gives 422 confirm_mismatch; nothing is locked or written', async () => {
  const studio = fakeStudio();
  await assert.rejects(
    archiveProject(ctxFor(owner, studio), 'alpha', 'alph'),
    isStudioError('VALIDATION_ERROR', 'confirm_mismatch'),
  );
  assert.deepEqual(studio.locks, []);
  assert.deepEqual(studio.committed, []);
});

test('L3: archive sets status and archivedAt, leaves channel pointers and revisions alone, and writes one project.archive audit row', async () => {
  const studio = fakeStudio();
  const channelsBefore = structuredClone(studio.channels);

  assert.deepEqual(await archiveProject(ctxFor(owner, studio), 'alpha', 'alpha'), { key: 'alpha' });

  assert.equal(nth(studio.projects, 0).status, 'archived');
  assert.deepEqual(nth(studio.projects, 0).archivedAt, NOW);
  assert.deepEqual(projectWrites(studio).map((write) => write.data), [{ status: 'archived', archivedAt: NOW }]);
  assert.deepEqual(studio.channels, channelsBefore);
  assert.deepEqual(
    studio.committed.filter((write) => write.model === 'channel'),
    [],
  );
  assert.equal(studio.reads[0], 'tx.lockProject');
  const audit = nth(auditWrites(studio), 0);
  assert.equal(audit.action, 'project.archive');
  assert.equal(audit.actorId, 'm-owner');
  assert.equal(audit.projectId, 'p-alpha');
  assert.equal(audit.targetId, 'p-alpha');
  assert.equal(audit.meta, undefined);
});

test('L4: repeating archive or restore in its target state writes nothing and adds no audit row', async () => {
  const studio = fakeStudio();
  await archiveProject(ctxFor(owner, studio), 'alpha', 'alpha');
  const afterFirstArchive = studio.committed.length;
  await archiveProject(ctxFor(owner, studio), 'alpha', 'alpha');
  assert.equal(studio.committed.length, afterFirstArchive);
  assert.equal(auditWrites(studio).length, 1);

  await restoreProject(ctxFor(owner, studio), 'alpha');
  assert.equal(auditWrites(studio).length, 2);
  const afterRestore = studio.committed.length;
  await restoreProject(ctxFor(owner, studio), 'alpha');
  assert.equal(studio.committed.length, afterRestore);
  assert.equal(auditWrites(studio).length, 2);
});

test('L5: restore clears status and archivedAt, leaves channel pointers alone, and writes one project.restore audit row', async () => {
  const studio = fakeStudio({ projects: [alpha({ status: 'archived', archivedAt: NOW })] });
  const channelsBefore = structuredClone(studio.channels);

  assert.deepEqual(await restoreProject(ctxFor(owner, studio), 'alpha'), { key: 'alpha' });

  assert.equal(nth(studio.projects, 0).status, 'active');
  assert.equal(nth(studio.projects, 0).archivedAt, null);
  assert.deepEqual(projectWrites(studio).map((write) => write.data), [{ status: 'active', archivedAt: null }]);
  assert.deepEqual(studio.channels, channelsBefore);
  const audit = nth(auditWrites(studio), 0);
  assert.equal(audit.action, 'project.restore');
  assert.equal(audit.actorId, 'm-owner');
  assert.equal(audit.projectId, 'p-alpha');
  assert.equal(audit.targetId, 'p-alpha');
});

test('L6: an unknown key is 404 for update, archive and restore; the lock finds no row and nothing is written', async () => {
  const studio = fakeStudio();
  await assert.rejects(updateProject(ctxFor(owner, studio), 'ghost', { name: 'x' }), isStudioError('NOT_FOUND', null));
  await assert.rejects(archiveProject(ctxFor(owner, studio), 'ghost', 'ghost'), isStudioError('NOT_FOUND', null));
  await assert.rejects(restoreProject(ctxFor(owner, studio), 'ghost'), isStudioError('NOT_FOUND', null));
  assert.deepEqual(studio.locks, ['ghost', 'ghost', 'ghost']);
  assert.deepEqual(studio.committed, []);
});

test('L7: a member or editor gets 403 from every lifecycle write before any read, lock, transaction or write', async () => {
  const calls: Array<(ctx: ServiceCtx) => Promise<unknown>> = [
    (ctx) => updateProject(ctx, 'alpha', { name: 'x' }),
    (ctx) => archiveProject(ctx, 'alpha', 'alpha'),
    (ctx) => restoreProject(ctx, 'alpha'),
  ];
  for (const actor of [member, editor]) {
    for (const call of calls) {
      const studio = fakeStudio();
      await assert.rejects(call(ctxFor(actor, studio)), isStudioError('FORBIDDEN', null));
      assert.deepEqual(studio.reads, []);
      assert.deepEqual(studio.txOptions, []);
      assert.deepEqual(studio.locks, []);
      assert.deepEqual(studio.committed, []);
    }
  }
});
