import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ZodError } from 'zod';

import type { MovedLatestChannel } from '../src/server/db/move-latest-rows.ts';
import type { StudioTx } from '../src/server/db/studio-db-types.ts';
import { moveLatestForPublish } from '../src/server/projects/move-latest.ts';

const AT = new Date('2026-12-24T00:00:00Z');
const INPUT = { releaseId: 'rel-2', actorId: 'member-a', auditId: 'audit-1', at: AT };

// Fake transaction handle. `moveLatestChannels` returns the rows it is given; `channelMove.createMany`
// records one call with its rows. `channelMove.create` is logged too, so a test can prove it never runs.
// Every call is logged in order so a test can see what ran and what did not.
function fakeTx(moved: MovedLatestChannel[]) {
  const calls: string[] = [];
  const created: Array<Record<string, unknown>> = [];
  const tx = {
    moveLatestChannels: async (releaseId: string, actorId: string) => {
      calls.push(`moveLatestChannels:${releaseId}:${actorId}`);
      return moved;
    },
    channelMove: {
      createMany: async (args: { data: Array<Record<string, unknown>> }) => {
        calls.push('channelMove.createMany');
        created.push(...args.data);
        return { count: args.data.length };
      },
      create: async () => {
        calls.push('channelMove.create');
        throw new Error('channelMove.create must not run on the publish path');
      },
    },
  };
  return { tx: tx as unknown as StudioTx, calls, created };
}

const TWO_MOVED: MovedLatestChannel[] = [
  { projectKey: 'alpha', channelName: 'staging', fromRelease: null },
  { projectKey: 'beta', channelName: 'production', fromRelease: 'rel-1' },
];

test('move-latest V2: one history row per moved channel, reason publish, from and to, with actor, auditId and at', async () => {
  const { tx, created } = fakeTx(TWO_MOVED);
  const count = await moveLatestForPublish(tx, INPUT);
  assert.equal(count, 2);
  assert.deepEqual(created, [
    {
      projectKey: 'alpha',
      channelName: 'staging',
      fromRelease: null,
      toRelease: 'rel-2',
      reason: 'publish',
      actorId: 'member-a',
      auditId: 'audit-1',
      at: AT,
    },
    {
      projectKey: 'beta',
      channelName: 'production',
      fromRelease: 'rel-1',
      toRelease: 'rel-2',
      reason: 'publish',
      actorId: 'member-a',
      auditId: 'audit-1',
      at: AT,
    },
  ]);
});

test('move-latest V2: every history row carries the auditId it was given', async () => {
  const { tx, created } = fakeTx(TWO_MOVED);
  await moveLatestForPublish(tx, INPUT);
  assert.equal(created.length, 2);
  assert.ok(created.every((row) => row.auditId === 'audit-1'));
});

test('move-latest V2: the move runs first, then one createMany writes the history; create never runs', async () => {
  const { tx, calls } = fakeTx(TWO_MOVED);
  await moveLatestForPublish(tx, INPUT);
  assert.deepEqual(calls, ['moveLatestChannels:rel-2:member-a', 'channelMove.createMany']);
});

test('move-latest V2: the actor is passed to the move, so it is recorded on the channel as well as in history', async () => {
  const { tx, calls } = fakeTx(TWO_MOVED);
  await moveLatestForPublish(tx, { ...INPUT, actorId: 'member-z' });
  assert.deepEqual(calls[0], 'moveLatestChannels:rel-2:member-z');
});

test('move-latest V3: none moved returns zero, writes zero history rows and makes no createMany call', async () => {
  const { tx, calls, created } = fakeTx([]);
  const count = await moveLatestForPublish(tx, INPUT);
  assert.equal(count, 0);
  assert.equal(created.length, 0);
  assert.deepEqual(calls, ['moveLatestChannels:rel-2:member-a']);
});

test('move-latest: releaseId is validated and passed to the move as given', async () => {
  const { tx, calls } = fakeTx([]);
  await moveLatestForPublish(tx, { ...INPUT, releaseId: 'rel-9' });
  assert.deepEqual(calls, ['moveLatestChannels:rel-9:member-a']);
});

for (const [name, patch] of [
  ['releaseId with a space', { releaseId: 'rel 2' }],
  ['releaseId empty', { releaseId: '' }],
  ['actorId empty', { actorId: '' }],
  ['auditId empty', { auditId: '' }],
] as const) {
  test(`move-latest bad input: ${name} throws before any read, lock or write`, async () => {
    const { tx, calls, created } = fakeTx(TWO_MOVED);
    await assert.rejects(moveLatestForPublish(tx, { ...INPUT, ...patch }), ZodError);
    assert.deepEqual(calls, []);
    assert.equal(created.length, 0);
  });
}
