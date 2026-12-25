import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { resyncChannel } from '../src/server/delivery/outbox-service.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';

// S6 P9 (design section 6): the owner's resync of one channel. The transaction is a fake: the project lock returns the
// rows the test sets, the enqueue returns how many rows it queued, and the audit row is recorded. The checks are the
// refusals (before any queue or audit write) and the one accepted path, whose audit meta names no URL or secret.

const AT = new Date('2026-12-25T00:00:00.000Z');

type Lock = { project: { id: string; key: string; status: string }; channels: Array<Record<string, unknown>> } | null;

function fakeDb(options: { lock: Lock; queued: number }) {
  const enqueued: unknown[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const tx = {
    lockProject: async () => options.lock,
    enqueueOutbox: async (scope: unknown) => {
      enqueued.push(scope);
      return options.queued;
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        audits.push(data);
        return { id: 'audit-resync-1' };
      },
    },
  };
  const db = {
    $transaction: async (fn: (handle: unknown) => Promise<unknown>) => fn(tx),
  };
  return { db: db as unknown as StudioDb, enqueued, audits };
}

const CHANNEL = { id: 'c-1', projectId: 'p-1', name: 'production', policy: 'latest', releaseId: 'rel-1', revision: 4 };
const ACTIVE = { id: 'p-1', key: 'alpha', status: 'active' };

function ctxFor(db: StudioDb) {
  return { db, actor: { memberId: 'm-owner' }, requestId: 'req-resync', clientIp: null, now: () => AT };
}

test('S6 P9 resync: an active channel with a release queues one row and audits the resync, with no URL in meta', async () => {
  const fake = fakeDb({ lock: { project: ACTIVE, channels: [CHANNEL] }, queued: 1 });

  const result = await resyncChannel(ctxFor(fake.db), 'alpha', 'production');

  assert.deepEqual(result, { channelName: 'production', channelRevision: 4, queued: 1 });
  assert.deepEqual(fake.enqueued, [{ event: 'channel.moved', projectId: 'p-1', channelName: 'production' }]);
  assert.equal(fake.audits.length, 1);
  const audit = fake.audits[0];
  assert.equal(audit?.action, 'delivery.resync');
  assert.deepEqual(audit?.meta, { operation: 'resync', projectId: 'p-1' });
  assert.equal(JSON.stringify(audit).includes('https://'), false, 'no URL in the audit row');
});

test('S6 P9 resync: a project with no enabled webhook queues nothing, writes no audit and answers 409', async () => {
  const fake = fakeDb({ lock: { project: ACTIVE, channels: [CHANNEL] }, queued: 0 });
  await assert.rejects(
    () => resyncChannel(ctxFor(fake.db), 'alpha', 'production'),
    (error: unknown) =>
      error instanceof StudioHandlerError && error.code === 'CONFLICT' && error.reason === 'webhook_not_enabled',
  );
  assert.equal(fake.audits.length, 0);
});

test('S6 P9 resync: a channel with no release is 422 no_release before any queue', async () => {
  const fake = fakeDb({ lock: { project: ACTIVE, channels: [{ ...CHANNEL, releaseId: null }] }, queued: 1 });
  await assert.rejects(
    () => resyncChannel(ctxFor(fake.db), 'alpha', 'production'),
    (error: unknown) =>
      error instanceof StudioHandlerError && error.code === 'VALIDATION_ERROR' && error.reason === 'no_release',
  );
  assert.equal(fake.enqueued.length, 0);
});

test('S6 P9 resync: an archived project is 409 project_archived before any queue', async () => {
  const fake = fakeDb({ lock: { project: { ...ACTIVE, status: 'archived' }, channels: [CHANNEL] }, queued: 1 });
  await assert.rejects(
    () => resyncChannel(ctxFor(fake.db), 'alpha', 'production'),
    (error: unknown) =>
      error instanceof StudioHandlerError && error.code === 'CONFLICT' && error.reason === 'project_archived',
  );
  assert.equal(fake.enqueued.length, 0);
});

test('S6 P9 resync: an unknown project or channel is 404', async () => {
  const noProject = fakeDb({ lock: null, queued: 1 });
  await assert.rejects(
    () => resyncChannel(ctxFor(noProject.db), 'missing', 'production'),
    (error: unknown) => error instanceof StudioHandlerError && error.code === 'NOT_FOUND',
  );
  const noChannel = fakeDb({ lock: { project: ACTIVE, channels: [CHANNEL] }, queued: 1 });
  await assert.rejects(
    () => resyncChannel(ctxFor(noChannel.db), 'alpha', 'staging'),
    (error: unknown) => error instanceof StudioHandlerError && error.code === 'NOT_FOUND',
  );
  assert.equal(noChannel.enqueued.length, 0);
});
