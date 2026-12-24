import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { createProject, type CreateProjectBody, type ServiceCtx } from '../src/server/projects/create-project.ts';
import type { ReleasePort } from '../src/server/projects/project-resource.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';

type Existing = { id: string; key: string; status: 'active' | 'archived' };
type Write = { model: string; op: string; data: Record<string, unknown> };
type FailPoint = 'project.create.p2002' | 'auditLog.create' | 'channelMove.create';

type FakeOptions = {
  existing?: Existing[];
  newest?: string | null;
  failOn?: FailPoint;
};

// Fake studio: writes inside $transaction are buffered and kept only when the callback resolves,
// so a throw discards them (rollback). A write made on the client (outside a transaction) is kept at once.
function fakeStudio(options: FakeOptions = {}) {
  const committed: Write[] = [];
  const reads: string[] = [];
  const txOptions: unknown[] = [];
  const txHandles: object[] = [];
  const newestTxs: unknown[] = [];
  const existing = options.existing ?? [];
  const newest = options.newest ?? null;

  const db = {
    project: {
      findUnique: async () => {
        reads.push('db.project.findUnique');
        throw new Error('read before can()');
      },
    },
    auditLog: {
      create: async (args: { data: Record<string, unknown> }) => {
        committed.push({ model: 'auditLog', op: 'create', data: args.data });
        return { id: 'a-outside' };
      },
    },
    $transaction: async (fn: (tx: StudioTx) => Promise<unknown>, opts?: unknown) => {
      txOptions.push(opts);
      const pending: Write[] = [];
      const tx = {
        project: {
          findUnique: async (args: { where: { key: string } }) => {
            reads.push('tx.project.findUnique');
            return existing.find((row) => row.key === args.where.key) ?? null;
          },
          create: async (args: { data: Record<string, unknown> }) => {
            if (options.failOn === 'project.create.p2002') {
              throw Object.assign(new Error('unique violation'), { code: 'P2002' });
            }
            pending.push({ model: 'project', op: 'create', data: args.data });
            return { id: 'p-new' };
          },
        },
        channel: {
          create: async (args: { data: Record<string, unknown> }) => {
            pending.push({ model: 'channel', op: 'create', data: args.data });
            return { id: 'c-new' };
          },
        },
        channelMove: {
          create: async (args: { data: Record<string, unknown> }) => {
            if (options.failOn === 'channelMove.create') throw new Error('move down');
            pending.push({ model: 'channelMove', op: 'create', data: args.data });
            return { id: 'm-new' };
          },
        },
        auditLog: {
          create: async (args: { data: Record<string, unknown> }) => {
            if (options.failOn === 'auditLog.create') throw new Error('audit down');
            pending.push({ model: 'auditLog', op: 'create', data: args.data });
            return { id: 'a-new' };
          },
        },
        auditIp: {},
      };
      txHandles.push(tx);
      const result = await fn(tx as unknown as StudioTx);
      committed.push(...pending);
      return result;
    },
  };

  const releases: ReleasePort = {
    lockNewest: async (tx) => {
      reads.push('releases.lockNewest');
      newestTxs.push(tx);
      return newest;
    },
    exists: async () => true,
  };

  return {
    db: db as unknown as StudioDb,
    releases,
    committed,
    reads,
    txOptions,
    txHandles,
    newestTxs,
  };
}

function ctxFor(actor: AuthenticatedActor, studio: ReturnType<typeof fakeStudio>): ServiceCtx {
  return {
    db: studio.db,
    actor,
    requestId: 'req-1',
    clientIp: null,
    releases: studio.releases,
    now: () => new Date('2026-12-23T00:00:00Z'),
  };
}

const owner: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const member: AuthenticatedActor = { memberId: 'm-member', role: 'member', projects: {} };
const editor: AuthenticatedActor = {
  memberId: 'm-editor',
  role: 'member',
  projects: { 'p-alpha': 'editor' },
};

const BODY: CreateProjectBody = { key: 'alpha', name: 'Alpha', note: 'Note', packageVersion: '1.0.0' };

async function assertConflict(promise: Promise<unknown>, reason: string): Promise<void> {
  await assert.rejects(
    promise,
    (error: unknown) =>
      error instanceof StudioHandlerError && error.code === 'CONFLICT' && error.reason === reason,
  );
}

test('C1: owner creates the project, a production channel on latest at revision 1, in one transaction; a caller id is ignored', async () => {
  const studio = fakeStudio({ newest: null });
  // Hostile extra fields: the service copies named fields only, so none of these reach a write.
  const hostile = { ...BODY, id: 'p-hostile', createdById: 'm-hostile', status: 'archived' } as unknown as CreateProjectBody;

  assert.deepEqual(await createProject(ctxFor(owner, studio), hostile), { key: 'alpha' });

  assert.deepEqual(
    studio.committed.map((write) => `${write.model}.${write.op}`),
    ['project.create', 'channel.create', 'auditLog.create'],
  );
  const project = studio.committed.find((write) => write.model === 'project');
  const channel = studio.committed.find((write) => write.model === 'channel');
  assert.ok(project && channel);
  assert.deepEqual(Object.keys(project.data).sort(), [
    'createdById',
    'imageHosts',
    'key',
    'name',
    'note',
    'packageVersion',
  ]);
  assert.deepEqual(project.data, {
    key: 'alpha',
    name: 'Alpha',
    note: 'Note',
    packageVersion: '1.0.0',
    imageHosts: [],
    createdById: 'm-owner',
  });
  assert.deepEqual(channel.data, {
    projectId: 'p-new',
    name: 'production',
    policy: 'latest',
    releaseId: null,
    revision: 1,
    updatedById: 'm-owner',
  });
  assert.deepEqual(studio.txOptions, [{ maxWait: 5000, timeout: 10000 }]);
});

test('C2: with no release, the project is created without a history row', async () => {
  const studio = fakeStudio({ newest: null });
  await createProject(ctxFor(owner, studio), BODY);
  assert.equal(
    studio.committed.some((write) => write.model === 'channelMove'),
    false,
  );
});

test('C3: with a release, the channel points at it and one history row carries the audit id; the newest read is inside the transaction', async () => {
  const studio = fakeStudio({ newest: 'r-1' });
  await createProject(ctxFor(owner, studio), BODY);

  const history = studio.committed.filter((write) => write.model === 'channelMove');
  assert.deepEqual(
    history.map((write) => write.data),
    [
      {
        projectKey: 'alpha',
        channelName: 'production',
        fromRelease: null,
        toRelease: 'r-1',
        reason: 'create',
        actorId: 'm-owner',
        auditId: 'a-new',
      },
    ],
  );
  const channel = studio.committed.find((write) => write.model === 'channel');
  assert.equal(channel?.data.releaseId, 'r-1');
  assert.equal(studio.newestTxs.length, 1);
  assert.equal(studio.newestTxs[0], studio.txHandles[0]);
  // The release head is the first statement of the transaction (S5 P6), before the key read.
  assert.deepEqual(studio.reads.slice(0, 2), ['releases.lockNewest', 'tx.project.findUnique']);
});

test('C4: an active or archived key, or a duplicate-key race (P2002), gives 409 key_taken and writes nothing', async () => {
  const archived = fakeStudio({ existing: [{ id: 'p-old', key: 'alpha', status: 'archived' }] });
  await assertConflict(createProject(ctxFor(owner, archived), BODY), 'key_taken');
  assert.deepEqual(archived.committed, []);

  const active = fakeStudio({ existing: [{ id: 'p-old', key: 'alpha', status: 'active' }] });
  await assertConflict(createProject(ctxFor(owner, active), BODY), 'key_taken');
  assert.deepEqual(active.committed, []);

  const race = fakeStudio({ failOn: 'project.create.p2002' });
  await assertConflict(createProject(ctxFor(owner, race), BODY), 'key_taken');
  assert.deepEqual(race.committed, []);
});

test('C5: a member (workspace or project role) gets FORBIDDEN before any read, lock or write', async () => {
  for (const actor of [member, editor]) {
    const studio = fakeStudio();
    await assert.rejects(
      createProject(ctxFor(actor, studio), BODY),
      (error: unknown) =>
        error instanceof StudioHandlerError && error.code === 'FORBIDDEN' && error.reason === null,
    );
    assert.deepEqual(studio.reads, []);
    assert.deepEqual(studio.txOptions, []);
    assert.deepEqual(studio.committed, []);
  }
});

test('C6: an audit failure, or a failure after the audit row, rolls back every write including the audit row', async () => {
  const auditFails = fakeStudio({ newest: 'r-1', failOn: 'auditLog.create' });
  await assert.rejects(createProject(ctxFor(owner, auditFails), BODY), /audit down/);
  assert.deepEqual(auditFails.committed, []);

  // The history write runs after the audit row. If the audit row were written outside the transaction,
  // it would survive this failure.
  const historyFails = fakeStudio({ newest: 'r-1', failOn: 'channelMove.create' });
  await assert.rejects(createProject(ctxFor(owner, historyFails), BODY), /move down/);
  assert.deepEqual(historyFails.committed, []);
});
