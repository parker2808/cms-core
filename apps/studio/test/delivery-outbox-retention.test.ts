import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getOutboxMaintenanceDb } from '../src/server/db/capability-handles.ts';
import type { OutboxMaintenanceDb } from '../src/server/db/studio-db-types.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';
import { OUTBOX_DELETE_BATCH_MAX, OUTBOX_RETENTION_DAYS } from '../src/server/delivery/outbox-policy.ts';
import { deleteExpiredOutboxRows } from '../src/server/housekeeping/outbox-retention.ts';

// S6 P9 (design section 6): housekeeping keeps sent and stale Outbox rows for 30 days, one batch per run. The handle
// is checked through the real wrapper over a fake raw client: the status set, the cut-off and the batch bound are
// the statement's arguments, and failed, pending and sending rows are never named.

const NOW = new Date('2026-12-25T12:00:00.000Z');
const CUTOFF = new Date(NOW.getTime() - OUTBOX_RETENTION_DAYS * 24 * 60 * 60 * 1000);

test('S6 P9 retention: 30 days, a batch of 500, and only sent and stale rows are deleted', async () => {
  assert.equal(OUTBOX_RETENTION_DAYS, 30);
  assert.equal(OUTBOX_DELETE_BATCH_MAX, 500);

  const calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  const outbox = {
    findMany: async (args: Record<string, unknown>) => {
      calls.push({ op: 'findMany', args });
      return [{ id: 'ob-old-1' }, { id: 'ob-old-2' }];
    },
    deleteMany: async (args: Record<string, unknown>) => {
      calls.push({ op: 'deleteMany', args });
      return { count: 2 };
    },
  };
  const client = fakeClient({ outbox });
  const handle = getOutboxMaintenanceDb(wrapPrismaClientAsStudioDb(client));

  const deleted = await deleteExpiredOutboxRows(handle, NOW);

  assert.equal(deleted, 2);
  const find = calls[0]?.args as { where: { status: { in: string[] }; createdAt: { lt: Date } }; take: number };
  assert.deepEqual(find.where.status.in, ['sent', 'stale'], 'only sent and stale rows are candidates');
  assert.equal(find.where.createdAt.lt.getTime(), CUTOFF.getTime());
  assert.equal(find.take, OUTBOX_DELETE_BATCH_MAX);

  const remove = calls[1]?.args as { where: { id: { in: string[] }; status: { in: string[] }; createdAt: { lt: Date } } };
  assert.deepEqual(remove.where.id.in, ['ob-old-1', 'ob-old-2'], 'the delete names the ids it found');
  assert.deepEqual(remove.where.status.in, ['sent', 'stale'], 'the delete repeats the status guard');
  assert.equal(remove.where.createdAt.lt.getTime(), CUTOFF.getTime(), 'the delete repeats the cut-off');
});

test('S6 P9 retention: no expired rows means no delete statement', async () => {
  const calls: string[] = [];
  const outbox = {
    findMany: async () => {
      calls.push('findMany');
      return [];
    },
    deleteMany: async () => {
      calls.push('deleteMany');
      return { count: 0 };
    },
  };
  const handle: OutboxMaintenanceDb = getOutboxMaintenanceDb(wrapPrismaClientAsStudioDb(fakeClient({ outbox })));

  assert.equal(await deleteExpiredOutboxRows(handle, NOW), 0);
  assert.deepEqual(calls, ['findMany']);
});

// A raw client for the wrapper: the delegates the test names. Any other model the wrapper binds is a delegate whose
// every operation throws, so an unexpected call fails the test instead of reaching a database.
function refusingDelegate(): unknown {
  const refuse = () => {
    throw new Error('this delegate is not used by the test');
  };
  return new Proxy({}, { get: () => refuse });
}

/** The raw client type the wrapper takes, named without importing the generated client into a test. */
type RawClient = Parameters<typeof wrapPrismaClientAsStudioDb>[0];

function fakeClient(models: Record<string, Record<string, (args: Record<string, unknown>) => unknown>>): RawClient {
  const target: Record<string, unknown> = {
    ...models,
    $disconnect: async () => undefined,
    $transaction: async () => {
      throw new Error('no transaction in this test');
    },
  };
  return new Proxy(target, {
    get(obj, prop) {
      if (typeof prop === 'string' && Object.hasOwn(obj, prop)) return obj[prop];
      return refusingDelegate();
    },
  }) as unknown as RawClient;
}
