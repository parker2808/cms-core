import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ZodError } from 'zod';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { addChannel, deleteChannel } from '../src/server/projects/channel-crud.ts';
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
type FailPoint = 'auditLog.create';
type Seed = {
  projects?: ProjectRow[];
  channels?: ChannelRow[];
  newest?: string | null;
  failOn?: FailPoint;
  /** Committed ChannelMove rows from earlier lives of a channel (S6 P7 revision seed). */
  history?: Array<Record<string, unknown>>;
};

function alpha(overrides: Partial<ProjectRow> = {}): ProjectRow {
  return { id: 'p-alpha', key: 'alpha', name: 'Alpha', status: 'active', archivedAt: null, ...overrides };
}

function channel(id: string, name: string, policy: string, releaseId: string | null): ChannelRow {
  return { id, projectId: 'p-alpha', name, policy, releaseId, revision: 1 };
}

// Production plus three more: four channels, so one more add is allowed.
function fourChannels(): ChannelRow[] {
  return [
    channel('c-prod', 'production', 'latest', 'r-1'),
    channel('c-stage', 'staging', 'pinned', 'r-0'),
    channel('c-qa', 'qa', 'latest', 'r-1'),
    channel('c-demo', 'demo', 'pinned', 'r-0'),
  ];
}

// Fake studio. Writes inside $transaction are buffered and applied to the in-memory rows only when
// the callback resolves, so a throw discards them. Plain reads outside the lock are recorded.
function fakeStudio(seed: Seed = {}) {
  const projects: ProjectRow[] = (seed.projects ?? [alpha()]).map((row) => ({ ...row }));
  const channels: ChannelRow[] = (seed.channels ?? fourChannels()).map((row) => ({ ...row }));
  const committed: Write[] = (seed.history ?? []).map((data) => ({ model: 'channelMove', op: 'create', data }));
  const reads: string[] = [];
  const locks: string[] = [];
  let transactions = 0;
  let auditSeq = 0;

  const db = {
    project: {
      findUnique: async () => {
        reads.push('db.project.findUnique');
        throw new Error('read before can()');
      },
    },
    auditLog: {
      create: async () => {
        throw new Error('audit outside a transaction');
      },
    },
    $transaction: async (fn: (tx: StudioTx) => Promise<unknown>) => {
      transactions += 1;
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
          // Plain read: never used by the service. Returns nothing, so a mutant that counts from it adds past the limit.
          findMany: async () => {
            reads.push('tx.channel.findMany');
            return [];
          },
          create: async (args: { data: Record<string, unknown> }) => {
            const row = {
              id: `c-new-${channels.length + 1}`,
              projectId: String(args.data.projectId),
              name: String(args.data.name),
              policy: String(args.data.policy),
              releaseId: (args.data.releaseId as string | null) ?? null,
              revision: Number(args.data.revision),
            };
            pending.push({ model: 'channel', op: 'create', data: args.data });
            applied.push(() => channels.push(row));
            return { id: row.id };
          },
          deleteMany: async (args: { where: { id: string; projectId: string } }) => {
            pending.push({ model: 'channel', op: 'deleteMany', where: args.where });
            const hits = channels.filter((c) => c.id === args.where.id && c.projectId === args.where.projectId);
            applied.push(() => {
              for (const hit of hits) channels.splice(channels.indexOf(hit), 1);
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
        // S6 P7 revision seed: counts the committed history rows of the name (the fake stores them in `committed`).
        countChannelHistoryForUpdate: async (projectKey: string, channelName: string) => {
          reads.push('tx.countChannelHistoryForUpdate');
          return committed.filter(
            (write) => write.model === 'channelMove' && write.data?.projectKey === projectKey && write.data?.channelName === channelName,
          ).length;
        },
        // S6 P7: recorded under its own model, so the channel and history assertions do not see it.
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
    // The head lock: a locking read that the transaction's first statement takes (S5 P6).
    lockNewest: async () => {
      reads.push('releases.lockNewest');
      return seed.newest ?? null;
    },
    exists: async () => true,
  };

  return { db: db as unknown as StudioDb, releases, committed, reads, locks, channels, projects, get transactions() { return transactions; } };
}

type FakeStudio = ReturnType<typeof fakeStudio>;

function ctxFor(actor: AuthenticatedActor, studio: FakeStudio): ServiceCtx {
  return {
    db: studio.db,
    actor,
    requestId: 'req-1',
    clientIp: null,
    releases: studio.releases,
    now: () => NOW,
  };
}

function writes(studio: FakeStudio, model: string): Record<string, unknown>[] {
  return studio.committed.filter((write) => write.model === model).map((write) => write.data ?? write.where ?? {});
}

/** Row at `index`; fails the test when the row is missing. */
function nth<T>(rows: readonly T[], index: number): T {
  const row = rows[index];
  assert.ok(row !== undefined, `missing row ${index}`);
  return row;
}

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const member: AuthenticatedActor = { memberId: 'm-member', role: 'member', projects: {} };
const editor: AuthenticatedActor = { memberId: 'm-editor', role: 'member', projects: { 'p-alpha': 'editor' } };

function isStudioError(code: string, reason: string | null) {
  return (error: unknown): boolean =>
    error instanceof StudioHandlerError && error.code === code && error.reason === reason;
}

test('H1: a sixth channel is refused with 409 limit_reached and nothing is written; a fifth is allowed', async () => {
  const full = fakeStudio({ channels: [...fourChannels(), channel('c-x', 'extra', 'latest', 'r-1')] });
  await assert.rejects(addChannel(ctxFor(owner, full), 'alpha', { name: 'sixth', policy: 'latest' }), isStudioError('CONFLICT', 'limit_reached'));
  assert.deepEqual(full.committed, []);
  assert.deepEqual(full.locks, ['alpha']);

  const room = fakeStudio();
  assert.deepEqual(await addChannel(ctxFor(owner, room), 'alpha', { name: 'fifth', policy: 'latest' }), { name: 'fifth' });
  assert.equal(writes(room, 'channel').length, 1);
});

test('H2: a duplicate name is 409 name_taken and writes nothing', async () => {
  const studio = fakeStudio();
  await assert.rejects(addChannel(ctxFor(owner, studio), 'alpha', { name: 'staging', policy: 'pinned' }), isStudioError('CONFLICT', 'name_taken'));
  assert.deepEqual(studio.committed, []);
});

test('H3: an archived project refuses add and delete with 409 project_archived; nothing is written', async () => {
  const studio = fakeStudio({ projects: [alpha({ status: 'archived', archivedAt: NOW })] });
  await assert.rejects(addChannel(ctxFor(owner, studio), 'alpha', { name: 'qa2', policy: 'latest' }), isStudioError('CONFLICT', 'project_archived'));
  await assert.rejects(deleteChannel(ctxFor(owner, studio), 'alpha', 'staging', 'staging'), isStudioError('CONFLICT', 'project_archived'));
  assert.deepEqual(studio.committed, []);
});

test('H4: production is never deletable: 409 channel_protected, the row stays, nothing is written', async () => {
  const studio = fakeStudio();
  await assert.rejects(deleteChannel(ctxFor(owner, studio), 'alpha', 'production', 'production'), isStudioError('CONFLICT', 'channel_protected'));
  assert.equal(studio.channels.some((c) => c.name === 'production'), true);
  assert.deepEqual(studio.committed, []);
});

test('H5: a confirm name that differs from the channel name is 422 confirm_mismatch before any lock', async () => {
  const studio = fakeStudio();
  await assert.rejects(deleteChannel(ctxFor(owner, studio), 'alpha', 'staging', 'stagin'), isStudioError('VALIDATION_ERROR', 'confirm_mismatch'));
  assert.deepEqual(studio.locks, []);
  assert.deepEqual(studio.committed, []);
});

test('H6: delete removes only the channel row, scoped by project and id; history rows are kept; audit meta names the channel', async () => {
  const studio = fakeStudio({ channels: [...fourChannels()] });
  assert.deepEqual(await deleteChannel(ctxFor(owner, studio), 'alpha', 'staging', 'staging'), { name: 'staging' });

  assert.equal(studio.channels.some((c) => c.name === 'staging'), false);
  const deletes = studio.committed.filter((write) => write.op === 'deleteMany');
  assert.deepEqual(deletes.map((write) => write.where), [{ id: 'c-stage', projectId: 'p-alpha' }]);
  assert.deepEqual(studio.committed.filter((write) => write.model === 'channelMove'), []);
  const audit = nth(writes(studio, 'auditLog'), 0);
  assert.equal(audit.action, 'channel.delete');
  assert.equal(audit.targetId, 'c-stage');
  assert.deepEqual(audit.meta, { channel: 'staging', policy: 'pinned', releaseId: 'r-0' });
});

test('H6b: deleting a channel whose releaseId is null writes audit meta of exactly {channel, policy}', async () => {
  const studio = fakeStudio({ channels: [...fourChannels(), channel('c-null', 'canary', 'latest', null)] });
  await deleteChannel(ctxFor(owner, studio), 'alpha', 'canary', 'canary');
  assert.equal(studio.channels.some((c) => c.name === 'canary'), false);
  const audit = nth(writes(studio, 'auditLog'), 0);
  assert.equal(audit.action, 'channel.delete');
  assert.deepEqual(audit.meta, { channel: 'canary', policy: 'latest' });
});

test('H7: a pinned add gets the newest release; history reason create points at the audit row; a null newest writes no history', async () => {
  const studio = fakeStudio({ newest: 'r-9' });
  await addChannel(ctxFor(owner, studio), 'alpha', { name: 'canary', policy: 'pinned' });

  const created = nth(writes(studio, 'channel'), 0);
  assert.deepEqual(created, {
    projectId: 'p-alpha',
    name: 'canary',
    policy: 'pinned',
    releaseId: 'r-9',
    revision: 1,
    updatedById: 'm-owner',
  });
  const audit = nth(writes(studio, 'auditLog'), 0);
  assert.equal(audit.action, 'channel.create');
  assert.deepEqual(audit.meta, { channel: 'canary', policy: 'pinned', releaseId: 'r-9' });
  const history = nth(writes(studio, 'channelMove'), 0);
  assert.deepEqual(history, {
    projectKey: 'alpha',
    channelName: 'canary',
    fromRelease: null,
    toRelease: 'r-9',
    reason: 'create',
    actorId: 'm-owner',
    auditId: 'a-1',
  });
  // The release head is locked first (S5 P6), then the project: the head is never taken after a project lock.
  assert.deepEqual(studio.reads.slice(0, 2), ['releases.lockNewest', 'tx.lockProject']);

  // S6 P7 (R1.2 item 7): the create row is written even with no release, so the revision seed sees this life.
  const empty = fakeStudio({ newest: null });
  await addChannel(ctxFor(owner, empty), 'alpha', { name: 'canary', policy: 'latest' });
  assert.equal(nth(writes(empty, 'channel'), 0).releaseId, null);
  assert.deepEqual(writes(empty, 'channelMove'), [
    {
      projectKey: 'alpha',
      channelName: 'canary',
      fromRelease: null,
      toRelease: null,
      reason: 'create',
      actorId: 'm-owner',
      auditId: 'a-1',
    },
  ]);
});

test('H9 (S6 P7): an add with a release enqueues one channel.moved for that channel, after its history row; a null release enqueues nothing', async () => {
  const studio = fakeStudio({ newest: 'r-9' });
  await addChannel(ctxFor(owner, studio), 'alpha', { name: 'canary', policy: 'pinned' });
  assert.deepEqual(writes(studio, 'outbox'), [{ event: 'channel.moved', projectId: 'p-alpha', channelName: 'canary' }]);
  const order = studio.committed.map((write) => write.model);
  assert.ok(order.indexOf('channelMove') < order.indexOf('outbox'), 'the enqueue comes after the history row, in the same transaction');

  const empty = fakeStudio({ newest: null });
  await addChannel(ctxFor(owner, empty), 'alpha', { name: 'canary', policy: 'latest' });
  assert.deepEqual(writes(empty, 'outbox'), []);
});

test('H10 (S6 P7 revision seed): a first add is revision 1; a name with earlier history starts one above its count; other names do not count', async () => {
  const fresh = fakeStudio({ newest: 'r-9' });
  await addChannel(ctxFor(owner, fresh), 'alpha', { name: 'canary', policy: 'pinned' });
  assert.equal(nth(writes(fresh, 'channel'), 0).revision, 1);
  assert.deepEqual(fresh.reads.slice(0, 3), ['releases.lockNewest', 'tx.lockProject', 'tx.countChannelHistoryForUpdate']);

  // Three earlier revisions of canary (a create and two moves), and a staging row that must not be counted.
  const history = [
    { projectKey: 'alpha', channelName: 'canary', fromRelease: null, toRelease: 'r-1', reason: 'create' },
    { projectKey: 'alpha', channelName: 'canary', fromRelease: 'r-1', toRelease: 'r-2', reason: 'publish' },
    { projectKey: 'alpha', channelName: 'canary', fromRelease: 'r-2', toRelease: 'r-3', reason: 'manual' },
    { projectKey: 'alpha', channelName: 'staging', fromRelease: null, toRelease: 'r-1', reason: 'create' },
  ];
  const again = fakeStudio({ newest: 'r-9', history });
  await addChannel(ctxFor(owner, again), 'alpha', { name: 'canary', policy: 'pinned' });
  assert.equal(nth(writes(again, 'channel'), 0).revision, 4);
});

test('H11 (S6 P7): a channel deleted and added again gets a higher revision than its first life, and a first life with no release counts too', async () => {
  const studio = fakeStudio({ newest: 'r-9' });
  await addChannel(ctxFor(owner, studio), 'alpha', { name: 'canary', policy: 'pinned' });
  assert.equal(nth(writes(studio, 'channel'), 0).revision, 1);
  await deleteChannel(ctxFor(owner, studio), 'alpha', 'canary', 'canary');
  await addChannel(ctxFor(owner, studio), 'alpha', { name: 'canary', policy: 'pinned' });
  // writes() also returns the delete's where clause, so select the channel creates by op.
  const creates = studio.committed.filter((write) => write.model === 'channel' && write.op === 'create');
  assert.equal(creates.length, 2);
  assert.equal(nth(creates, 1).data?.revision, 2, 'the second life starts above the first life revision 1');
  assert.equal(nth(creates, 1).data?.releaseId, 'r-9');

  // A first life created before any release leaves a create row with a null toRelease, and that row still counts.
  const later = fakeStudio({ newest: 'r-9', history: [{ projectKey: 'alpha', channelName: 'canary', fromRelease: null, toRelease: null, reason: 'create' }] });
  await addChannel(ctxFor(owner, later), 'alpha', { name: 'canary', policy: 'pinned' });
  assert.equal(nth(writes(later, 'channel'), 0).revision, 2);
  assert.deepEqual(writes(later, 'outbox'), [{ event: 'channel.moved', projectId: 'p-alpha', channelName: 'canary' }]);
});

test('H8: an invalid name or policy is rejected by the existing schemas, before the lock', async () => {
  const studio = fakeStudio();
  await assert.rejects(addChannel(ctxFor(owner, studio), 'alpha', { name: 'Bad Name', policy: 'latest' }), ZodError);
  await assert.rejects(addChannel(ctxFor(owner, studio), 'alpha', { name: 'ok-name', policy: 'manual' as never }), ZodError);
  assert.deepEqual(studio.locks, []);
});

test('unknown project is 404 for add and delete; unknown channel is 404 for delete; nothing is written', async () => {
  const studio = fakeStudio();
  await assert.rejects(addChannel(ctxFor(owner, studio), 'ghost', { name: 'qa2', policy: 'latest' }), isStudioError('NOT_FOUND', null));
  await assert.rejects(deleteChannel(ctxFor(owner, studio), 'ghost', 'staging', 'staging'), isStudioError('NOT_FOUND', null));
  await assert.rejects(deleteChannel(ctxFor(owner, studio), 'alpha', 'nope', 'nope'), isStudioError('NOT_FOUND', null));
  assert.deepEqual(studio.committed, []);
});

test('member and editor get 403 from add and delete before any read, lock, transaction or write', async () => {
  const calls: Array<(ctx: ServiceCtx) => Promise<unknown>> = [
    (ctx) => addChannel(ctx, 'alpha', { name: 'qa2', policy: 'latest' }),
    (ctx) => deleteChannel(ctx, 'alpha', 'staging', 'staging'),
  ];
  for (const actor of [member, editor]) {
    for (const call of calls) {
      const studio = fakeStudio();
      await assert.rejects(call(ctxFor(actor, studio)), isStudioError('FORBIDDEN', null));
      assert.deepEqual(studio.reads, []);
      assert.equal(studio.transactions, 0);
      assert.deepEqual(studio.locks, []);
      assert.deepEqual(studio.committed, []);
    }
  }
});

test('an audit failure rolls back every write: the channel row, the history row and the audit row', async () => {
  const add = fakeStudio({ newest: 'r-9', failOn: 'auditLog.create' });
  await assert.rejects(addChannel(ctxFor(owner, add), 'alpha', { name: 'canary', policy: 'pinned' }), /audit down/);
  assert.deepEqual(add.committed, []);
  assert.equal(add.channels.length, 4);

  const del = fakeStudio({ failOn: 'auditLog.create' });
  await assert.rejects(deleteChannel(ctxFor(owner, del), 'alpha', 'staging', 'staging'), /audit down/);
  assert.deepEqual(del.committed, []);
  assert.equal(del.channels.some((c) => c.name === 'staging'), true);
});
