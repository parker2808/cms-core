import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getDeliveryDb } from '../src/server/db/index.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';

// The wrapper's parameter type, so this test never imports the generated Prisma client (the test lint bans it).
type PrismaClientArg = Parameters<typeof wrapPrismaClientAsStudioDb>[0];

// S6 P6 read handle rows (design section 4). A fake Prisma client records each call, so the test sees the exact query
// shapes. Reads use findUnique and findMany only; the one write is the conditional token touch.

type Call = { model: string; op: string; args: unknown };

function fakeClient(calls: Call[]): unknown {
  const delegate = (model: string, ops: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [op, result] of Object.entries(ops)) {
      out[op] = async (args: unknown) => {
        calls.push({ model, op, args });
        return typeof result === 'function' ? result() : result;
      };
    }
    return out;
  };
  // Every delegate the narrow wrapper binds at construction, plus the delivery reads.
  const bound = {
    member: delegate('member', { findUnique: null, create: null, update: null, updateMany: null }),
    user: delegate('user', { create: null, findUnique: null, update: null }),
    account: delegate('account', { create: null, findFirst: null }),
    session: delegate('session', { create: null, findUnique: null, findMany: [], update: null, delete: null, deleteMany: null }),
    auditLog: delegate('auditLog', { create: null, findMany: [] }),
    auditIp: delegate('auditIp', { create: null }),
    rateLimitBucket: delegate('rateLimitBucket', { findUnique: null, upsert: null }),
    project: delegate('project', {
      findUnique: () => ({ id: 'p-alpha', key: 'alpha' }),
      findMany: [],
    }),
    channel: delegate('channel', {
      findMany: [],
      findUnique: () => ({ name: 'production', releaseId: 'rel-1', revision: 2 }),
    }),
    channelMove: delegate('channelMove', { findMany: [] }),
    projectWebhook: delegate('projectWebhook', { findUnique: null }),
    outbox: delegate('outbox', { findMany: [] }),
    draft: delegate('draft', { findUnique: null, findMany: [] }),
    deliveryToken: delegate('deliveryToken', {
      findUnique: null,
      // The wrapper binds findMany for the list at construction (S6 P5); the handle never calls it.
      findMany: [],
      updateMany: { count: 1 },
    }),
    releaseProjectChecksum: delegate('releaseProjectChecksum', { findUnique: () => ({ checksum: 'c'.repeat(64) }) }),
    release: delegate('release', { findUnique: () => null }),
    releaseItem: delegate('releaseItem', { findMany: [] }),
    itemBlob: delegate('itemBlob', { findMany: [] }),
  };
  return { ...bound, $disconnect: async () => {}, $transaction: async () => {} };
}

function handleFor(calls: Call[]) {
  const studio = wrapPrismaClientAsStudioDb(fakeClient(calls) as PrismaClientArg);
  return getDeliveryDb(studio);
}

test('the token lookup is by prefix and selects only the fields the route needs', async () => {
  const calls: Call[] = [];
  await handleFor(calls).findTokenByPrefix('cmsd_abcdefgh');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.model, 'deliveryToken');
  assert.equal(calls[0]?.op, 'findUnique');
  assert.deepEqual(calls[0]?.args, {
    where: { prefix: 'cmsd_abcdefgh' },
    select: { id: true, projectId: true, hash: true, channelName: true, revokedAt: true, lastUsedAt: true },
  });
});

test('the channel lookup uses the (projectId, name) key, and the checksum lookup uses (releaseId, projectKey)', async () => {
  const calls: Call[] = [];
  const db = handleFor(calls);
  await db.findChannel('p-alpha', 'production');
  await db.findProjectChecksum('rel-1', 'alpha');
  assert.deepEqual(calls[0]?.args, {
    where: { projectId_name: { projectId: 'p-alpha', name: 'production' } },
    select: { name: true, releaseId: true, revision: true },
  });
  assert.deepEqual(calls[1]?.args, {
    where: { releaseId_projectKey: { releaseId: 'rel-1', projectKey: 'alpha' } },
    select: { checksum: true },
  });
});

test('item and blob reads are scoped to the given scopes and checksums only', async () => {
  const calls: Call[] = [];
  const db = handleFor(calls);
  await db.findItems('rel-1', ['shared', 'alpha']);
  await db.findBlobs(['x'.repeat(64)]);
  assert.deepEqual(calls[0]?.args, {
    where: { releaseId: 'rel-1', scope: { in: ['shared', 'alpha'] } },
    select: { kind: true, scope: true, key: true, blobChecksum: true },
    orderBy: [{ kind: 'asc' }, { scope: 'asc' }, { key: 'asc' }],
  });
  assert.deepEqual(calls[1]?.args, {
    where: { checksum: { in: ['x'.repeat(64)] } },
    select: { checksum: true, doc: true },
  });
});

test('the project lookup selects the id, the key and the stored image host list (P6b), and nothing else', async () => {
  const calls: Call[] = [];
  await handleFor(calls).findProjectById('p-alpha');
  assert.equal(calls[0]?.model, 'project');
  assert.equal(calls[0]?.op, 'findUnique');
  assert.deepEqual(calls[0]?.args, { where: { id: 'p-alpha' }, select: { id: true, key: true, imageHosts: true } });
});

test('the touch is one conditional update: only when never used or stale, and the package only when given', async () => {
  const calls: Call[] = [];
  const db = handleFor(calls);
  const now = new Date('2026-12-26T12:00:00.000Z');
  const stale = new Date('2026-12-26T11:55:00.000Z');
  await db.touchToken('t-1', stale, now, '0.2.0');
  await db.touchToken('t-1', stale, now, null);
  assert.deepEqual(calls[0]?.args, {
    where: { id: 't-1', OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: stale } }] },
    data: { lastUsedAt: now, lastPackage: '0.2.0' },
  });
  assert.deepEqual(calls[1]?.args, {
    where: { id: 't-1', OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: stale } }] },
    data: { lastUsedAt: now },
  });
  assert.equal(calls[0]?.op, 'updateMany');
});

test('a full read sequence performs no create, update, delete or upsert except the touch', async () => {
  const calls: Call[] = [];
  const db = handleFor(calls);
  await db.findTokenByPrefix('cmsd_abcdefgh');
  await db.findProjectById('p-alpha');
  await db.findChannel('p-alpha', 'production');
  await db.findProjectChecksum('rel-1', 'alpha');
  await db.findRelease('rel-1');
  await db.findItems('rel-1', ['shared', 'alpha']);
  await db.findBlobs([]);
  const mutations = calls.filter((call) => /^(create|update|updateMany|delete|deleteMany|upsert|createMany)$/.test(call.op));
  assert.deepEqual(mutations, []);
});
