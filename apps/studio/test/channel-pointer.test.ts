import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ZodError } from 'zod';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { changePolicy, moveChannel } from '../src/server/projects/channel-pointer.ts';
import type { ServiceCtx } from '../src/server/projects/create-project.ts';
import type { ReleasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';

const NOW = new Date('2026-12-23T00:00:00Z');

type ProjectRow = { id: string; key: string; name: string; status: 'active' | 'archived'; archivedAt: Date | null };
type ChannelRow = {
  id: string;
  projectId: string;
  name: string;
  policy: string;
  releaseId: string | null;
  revision: number;
};
type Write = { model: string; op: string; where?: Record<string, unknown>; data?: Record<string, unknown> };
type Seed = {
  projects?: ProjectRow[];
  channels?: ChannelRow[];
  /** Newest release id; `null` means no release exists. Default `r-2`. */
  newest?: string | null;
  /** Release ids `exists` accepts. Default r-0, r-1, r-2. */
  releases?: string[];
  failOn?: 'auditLog.create';
};

function alpha(overrides: Partial<ProjectRow> = {}): ProjectRow {
  return { id: 'p-alpha', key: 'alpha', name: 'Alpha', status: 'active', archivedAt: null, ...overrides };
}

function channel(id: string, name: string, policy: string, releaseId: string | null, revision = 1): ChannelRow {
  return { id, projectId: 'p-alpha', name, policy, releaseId, revision };
}

function standardChannels(): ChannelRow[] {
  return [channel('c-prod', 'production', 'latest', 'r-1'), channel('c-stage', 'staging', 'pinned', 'r-0')];
}

// Fake studio. Writes inside $transaction are buffered and applied to the in-memory rows only when the
// callback resolves, so a throw discards them. `updateMany` honours its `where` clause. History and
// audit writes outside a transaction throw, so a mutant that writes them there turns its row red.
function fakeStudio(seed: Seed = {}) {
  const projects: ProjectRow[] = (seed.projects ?? [alpha()]).map((row) => ({ ...row }));
  const channels: ChannelRow[] = (seed.channels ?? standardChannels()).map((row) => ({ ...row }));
  const known = new Set(seed.releases ?? ['r-0', 'r-1', 'r-2']);
  const committed: Write[] = [];
  const reads: string[] = [];
  const locks: string[] = [];
  let auditSeq = 0;

  const db = {
    project: {
      findUnique: async () => {
        reads.push('db.project.findUnique');
        throw new Error('read before can()');
      },
    },
    channelMove: {
      create: async () => {
        throw new Error('history outside a transaction');
      },
    },
    auditLog: {
      create: async () => {
        throw new Error('audit outside a transaction');
      },
    },
    $transaction: async (fn: (tx: StudioTx) => Promise<unknown>) => {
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
            channels: channels.filter((c) => c.projectId === row.id).map((c) => ({ ...c })),
          };
        },
        channel: {
          updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            pending.push({ model: 'channel', op: 'updateMany', where: args.where, data: args.data });
            const hits = channels.filter((row) =>
              Object.entries(args.where).every(([field, value]) => (row as Record<string, unknown>)[field] === value),
            );
            applied.push(() => {
              for (const hit of hits) Object.assign(hit, args.data);
            });
            return { count: hits.length };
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
            if (seed.failOn === 'auditLog.create') throw new Error('audit down');
            auditSeq += 1;
            pending.push({ model: 'auditLog', op: 'create', data: args.data });
            return { id: `a-${auditSeq}` };
          },
        },
        // S6 P7: the enqueue is recorded as its own write, so the history and audit assertions are unchanged.
        enqueueOutbox: async (scope: Record<string, unknown>) => {
          pending.push({ model: 'outbox', op: 'enqueue', data: scope });
          return 0;
        },
      };
      const result = await fn(tx as unknown as StudioTx);
      committed.push(...pending);
      for (const apply of applied) apply();
      return result;
    },
  };

  const releases: ReleasePort = {
    lockNewest: async () => {
      reads.push('releases.lockNewest');
      return seed.newest === undefined ? 'r-2' : seed.newest;
    },
    exists: async (_tx, id) => {
      reads.push('releases.exists');
      return known.has(id);
    },
  };

  return { db: db as unknown as StudioDb, releases, committed, reads, locks, channels, projects };
}

type FakeStudio = ReturnType<typeof fakeStudio>;

function ctxFor(actor: AuthenticatedActor, studio: FakeStudio): ServiceCtx {
  return { db: studio.db, actor, requestId: 'req-1', clientIp: null, releases: studio.releases, now: () => NOW };
}

function writes(studio: FakeStudio, model: string): Record<string, unknown>[] {
  return studio.committed.filter((write) => write.model === model).map((write) => write.data ?? write.where ?? {});
}

function row(studio: FakeStudio, name: string): ChannelRow {
  const found = studio.channels.find((c) => c.name === name);
  assert.ok(found !== undefined, `missing channel ${name}`);
  return found;
}

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const member: AuthenticatedActor = { memberId: 'm-member', role: 'member', projects: {} };
const editor: AuthenticatedActor = { memberId: 'm-editor', role: 'member', projects: { 'p-alpha': 'editor' } };

function isStudioError(code: string, reason: string | null) {
  return (error: unknown): boolean =>
    error instanceof StudioHandlerError && error.code === code && error.reason === reason;
}

test('M1: a stale revision is 409 for both ops, also when the target is already current', async () => {
  // staging is at revision 2 while the caller still holds revision 1.
  const studio = fakeStudio({ channels: [channel('c-prod', 'production', 'latest', 'r-1'), channel('c-stage', 'staging', 'pinned', 'r-0', 2)] });
  const ctx = ctxFor(owner, studio);
  await assert.rejects(changePolicy(ctx, 'alpha', 'staging', { policy: 'pinned', expectedRevision: 1 }), isStudioError('CONFLICT', 'stale'));
  await assert.rejects(changePolicy(ctx, 'alpha', 'staging', { policy: 'latest', expectedRevision: 1 }), isStudioError('CONFLICT', 'stale'));
  await assert.rejects(moveChannel(ctx, 'alpha', 'staging', { toReleaseId: 'r-0', reason: 'manual', expectedRevision: 1 }), isStudioError('CONFLICT', 'stale'));
  await assert.rejects(moveChannel(ctx, 'alpha', 'staging', { toReleaseId: 'r-2', reason: 'manual', expectedRevision: 1 }), isStudioError('CONFLICT', 'stale'));
  assert.deepEqual(studio.committed, []);
  assert.equal(row(studio, 'staging').revision, 2);
});

test('S6 P7 E1: a policy change that keeps the release still bumps the revision and enqueues channel.moved after its history row', async () => {
  const studio = fakeStudio();
  // production is latest on r-1; pinning keeps r-1 but is a revision change (R1.2 review note a).
  const result = await changePolicy(ctxFor(owner, studio), 'alpha', 'production', { policy: 'pinned', expectedRevision: 1 });
  assert.deepEqual(result, { name: 'production', revision: 2, changed: true });
  assert.equal(row(studio, 'production').releaseId, 'r-1');
  assert.deepEqual(writes(studio, 'outbox'), [{ event: 'channel.moved', projectId: 'p-alpha', channelName: 'production' }]);
  const order = studio.committed.map((write) => write.model);
  assert.ok(order.indexOf('channelMove') < order.indexOf('outbox'));
});

test('S6 P7 E2: a manual move enqueues channel.moved for that channel only', async () => {
  const studio = fakeStudio();
  await moveChannel(ctxFor(owner, studio), 'alpha', 'staging', { toReleaseId: 'r-2', reason: 'manual', expectedRevision: 1 });
  assert.deepEqual(writes(studio, 'outbox'), [{ event: 'channel.moved', projectId: 'p-alpha', channelName: 'staging' }]);
});

test('S6 P7 E3: a no-op move or an unchanged policy enqueues nothing', async () => {
  const moved = fakeStudio();
  await moveChannel(ctxFor(owner, moved), 'alpha', 'production', { toReleaseId: 'r-1', reason: 'manual', expectedRevision: 1 });
  assert.deepEqual(moved.committed, []);

  const unchanged = fakeStudio();
  await changePolicy(ctxFor(owner, unchanged), 'alpha', 'production', { policy: 'latest', expectedRevision: 1 });
  assert.deepEqual(unchanged.committed, []);
});

test('M2: a pinned channel changed to latest moves to the newest release and writes one policy history row', async () => {
  const studio = fakeStudio();
  const result = await changePolicy(ctxFor(owner, studio), 'alpha', 'staging', { policy: 'latest', expectedRevision: 1 });
  assert.deepEqual(result, { name: 'staging', revision: 2, changed: true });
  // The release head is locked first (S5 P6), then the project: policy changes never take the project before the head.
  assert.deepEqual(studio.reads.slice(0, 2), ['releases.lockNewest', 'tx.lockProject']);
  assert.equal(row(studio, 'staging').policy, 'latest');
  assert.equal(row(studio, 'staging').releaseId, 'r-2');
  assert.deepEqual(writes(studio, 'channelMove'), [
    {
      projectKey: 'alpha',
      channelName: 'staging',
      fromRelease: 'r-0',
      toRelease: 'r-2',
      reason: 'policy',
      actorId: 'm-owner',
      auditId: 'a-1',
    },
  ]);
  assert.deepEqual(writes(studio, 'auditLog')[0], {
    action: 'channel.policy',
    outcome: 'ok',
    actorId: 'm-owner',
    actorLogin: null,
    targetType: 'channel',
    targetId: 'c-stage',
    projectId: 'p-alpha',
    requestId: 'req-1',
    meta: { channel: 'staging', policy: 'latest', releaseId: 'r-2' },
    at: NOW,
  });
});

test('M2b: a latest channel changed to pinned still writes a history row, from equal to equal', async () => {
  const studio = fakeStudio();
  const result = await changePolicy(ctxFor(owner, studio), 'alpha', 'production', { policy: 'pinned', expectedRevision: 1 });
  assert.deepEqual(result, { name: 'production', revision: 2, changed: true });
  assert.equal(row(studio, 'production').releaseId, 'r-1');
  assert.deepEqual(writes(studio, 'channelMove'), [
    {
      projectKey: 'alpha',
      channelName: 'production',
      fromRelease: 'r-1',
      toRelease: 'r-1',
      reason: 'policy',
      actorId: 'm-owner',
      auditId: 'a-1',
    },
  ]);
});

test('M3: an unknown release is 422 release_not_found, read under the lock, and nothing is written', async () => {
  const studio = fakeStudio();
  await assert.rejects(
    moveChannel(ctxFor(owner, studio), 'alpha', 'production', { toReleaseId: 'r-404', reason: 'manual', expectedRevision: 1 }),
    isStudioError('VALIDATION_ERROR', 'release_not_found'),
  );
  assert.deepEqual(studio.locks, ['alpha']);
  assert.ok(studio.reads.indexOf('tx.lockProject') < studio.reads.indexOf('releases.exists'));
  assert.deepEqual(studio.committed, []);
  assert.equal(row(studio, 'production').revision, 1);
});

test('M4: a move to the current release writes nothing and keeps the revision', async () => {
  const studio = fakeStudio();
  const result = await moveChannel(ctxFor(owner, studio), 'alpha', 'production', { toReleaseId: 'r-1', reason: 'manual', expectedRevision: 1 });
  assert.deepEqual(result, { name: 'production', revision: 1, changed: false });
  assert.deepEqual(studio.committed, []);
  assert.equal(row(studio, 'production').revision, 1);
});

test('M5: an archived project refuses both ops with 409 project_archived and writes nothing', async () => {
  const studio = fakeStudio({ projects: [alpha({ status: 'archived', archivedAt: NOW })] });
  const ctx = ctxFor(owner, studio);
  await assert.rejects(changePolicy(ctx, 'alpha', 'staging', { policy: 'latest', expectedRevision: 1 }), isStudioError('CONFLICT', 'project_archived'));
  await assert.rejects(moveChannel(ctx, 'alpha', 'production', { toReleaseId: 'r-2', reason: 'manual', expectedRevision: 1 }), isStudioError('CONFLICT', 'project_archived'));
  assert.deepEqual(studio.committed, []);
});

test('M6: a rollback audits release.rollback and a manual move audits channel.move, the same action the gate checked', async () => {
  const studio = fakeStudio();
  const ctx = ctxFor(owner, studio);
  await moveChannel(ctx, 'alpha', 'production', { toReleaseId: 'r-0', reason: 'rollback', expectedRevision: 1 });
  await moveChannel(ctx, 'alpha', 'staging', { toReleaseId: 'r-2', reason: 'manual', expectedRevision: 1 });
  const audits = writes(studio, 'auditLog');
  assert.equal(audits.length, 2);
  assert.equal(audits[0]?.action, 'release.rollback');
  assert.deepEqual(audits[0]?.meta, { channel: 'production', releaseId: 'r-0', reason: 'rollback' });
  assert.equal(audits[1]?.action, 'channel.move');
  assert.deepEqual(audits[1]?.meta, { channel: 'staging', releaseId: 'r-2', reason: 'manual' });
});

test('M7: a manual move writes the stored from and to, the reason and the audit id, and moves the pointer', async () => {
  const studio = fakeStudio();
  const result = await moveChannel(ctxFor(owner, studio), 'alpha', 'production', { toReleaseId: 'r-2', reason: 'manual', expectedRevision: 1 });
  assert.deepEqual(result, { name: 'production', revision: 2, changed: true });
  assert.equal(row(studio, 'production').releaseId, 'r-2');
  assert.equal(row(studio, 'production').revision, 2);
  assert.deepEqual(writes(studio, 'channelMove'), [
    {
      projectKey: 'alpha',
      channelName: 'production',
      fromRelease: 'r-1',
      toRelease: 'r-2',
      reason: 'manual',
      actorId: 'm-owner',
      auditId: 'a-1',
    },
  ]);
});

test('M8: a policy change with no release keeps the pointer null and audits meta without releaseId', async () => {
  const studio = fakeStudio({ newest: null, channels: [channel('c-prod', 'production', 'latest', 'r-1'), channel('c-stage', 'staging', 'pinned', null)] });
  const result = await changePolicy(ctxFor(owner, studio), 'alpha', 'staging', { policy: 'latest', expectedRevision: 1 });
  assert.deepEqual(result, { name: 'staging', revision: 2, changed: true });
  assert.equal(row(studio, 'staging').releaseId, null);
  assert.deepEqual(writes(studio, 'auditLog')[0]?.meta, { channel: 'staging', policy: 'latest' });
  assert.deepEqual(writes(studio, 'channelMove'), [
    {
      projectKey: 'alpha',
      channelName: 'staging',
      fromRelease: null,
      toRelease: null,
      reason: 'policy',
      actorId: 'm-owner',
      auditId: 'a-1',
    },
  ]);
});

test('forbidden: a member or editor is refused before any read, lock or write; rollback needs the owner', async () => {
  const studio = fakeStudio();
  for (const actor of [member, editor]) {
    const ctx = ctxFor(actor, studio);
    await assert.rejects(changePolicy(ctx, 'alpha', 'staging', { policy: 'latest', expectedRevision: 1 }), isStudioError('FORBIDDEN', null));
    await assert.rejects(moveChannel(ctx, 'alpha', 'production', { toReleaseId: 'r-2', reason: 'manual', expectedRevision: 1 }), isStudioError('FORBIDDEN', null));
    await assert.rejects(moveChannel(ctx, 'alpha', 'production', { toReleaseId: 'r-0', reason: 'rollback', expectedRevision: 1 }), isStudioError('FORBIDDEN', null));
  }
  assert.deepEqual(studio.reads, []);
  assert.deepEqual(studio.locks, []);
  assert.deepEqual(studio.committed, []);
});

test('unknown project and unknown channel are 404 and nothing is written', async () => {
  const studio = fakeStudio();
  const ctx = ctxFor(owner, studio);
  await assert.rejects(changePolicy(ctx, 'beta', 'staging', { policy: 'latest', expectedRevision: 1 }), isStudioError('NOT_FOUND', null));
  await assert.rejects(moveChannel(ctx, 'alpha', 'missing', { toReleaseId: 'r-2', reason: 'manual', expectedRevision: 1 }), isStudioError('NOT_FOUND', null));
  assert.deepEqual(studio.committed, []);
});

test('bad input is refused before any lock or read: key case, policy, reason and revision are schema-checked', async () => {
  const studio = fakeStudio();
  const ctx = ctxFor(owner, studio);
  await assert.rejects(changePolicy(ctx, 'ALPHA', 'staging', { policy: 'latest', expectedRevision: 1 }), ZodError);
  await assert.rejects(changePolicy(ctx, 'alpha', 'staging', { policy: 'draft' as never, expectedRevision: 1 }), ZodError);
  await assert.rejects(moveChannel(ctx, 'alpha', 'production', { toReleaseId: 'r-2', reason: 'cleanup' as never, expectedRevision: 1 }), ZodError);
  await assert.rejects(moveChannel(ctx, 'alpha', 'production', { toReleaseId: 'r-2', reason: 'manual', expectedRevision: 0 }), ZodError);
  assert.deepEqual(studio.reads, []);
  assert.deepEqual(studio.locks, []);
  assert.deepEqual(studio.committed, []);
});

test('an audit failure rolls back the pointer, the revision and the history row for both ops', async () => {
  const studio = fakeStudio({ failOn: 'auditLog.create' });
  const ctx = ctxFor(owner, studio);
  await assert.rejects(moveChannel(ctx, 'alpha', 'production', { toReleaseId: 'r-2', reason: 'manual', expectedRevision: 1 }), /audit down/);
  await assert.rejects(changePolicy(ctx, 'alpha', 'staging', { policy: 'latest', expectedRevision: 1 }), /audit down/);
  assert.deepEqual(studio.committed, []);
  assert.equal(row(studio, 'production').releaseId, 'r-1');
  assert.equal(row(studio, 'production').revision, 1);
  assert.equal(row(studio, 'staging').policy, 'pinned');
  assert.equal(row(studio, 'staging').revision, 1);
});

test('S3 T2 unit: policy and move write the channel only where {id, projectId, revision} matches the locked row', async () => {
  const studio = fakeStudio();
  const ctx = ctxFor(owner, studio);
  await changePolicy(ctx, 'alpha', 'staging', { policy: 'latest', expectedRevision: 1 });
  await moveChannel(ctx, 'alpha', 'production', { toReleaseId: 'r-2', reason: 'manual', expectedRevision: 1 });
  const updates = studio.committed.filter((write) => write.model === 'channel' && write.op === 'updateMany');
  assert.deepEqual(
    updates.map((write) => write.where),
    [
      { id: 'c-stage', projectId: 'p-alpha', revision: 1 },
      { id: 'c-prod', projectId: 'p-alpha', revision: 1 },
    ],
  );
});

test('S3 T2 unit: an unchanged policy at the current revision writes nothing and keeps the revision', async () => {
  const studio = fakeStudio();
  const result = await changePolicy(ctxFor(owner, studio), 'alpha', 'staging', { policy: 'pinned', expectedRevision: 1 });
  assert.deepEqual(result, { name: 'staging', revision: 1, changed: false });
  assert.deepEqual(studio.committed, []);
  assert.equal(row(studio, 'staging').revision, 1);
});
