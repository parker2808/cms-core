import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type ChangeResult,
  type ChannelState,
  checkChannelAdd,
  planManualMove,
  type PlannedChange,
  planPolicyChange,
  planProjectCreate,
} from '../src/server/projects/channel-plan.ts';

const KEY = 'lil-p';

function channel(policy: 'latest' | 'pinned', releaseId: string | null, revision = 4): ChannelState {
  return { name: 'production', policy, releaseId, revision };
}

function changeOf(result: ChangeResult): PlannedChange {
  if (!result.ok || result.change === null) assert.fail('expected a planned change');
  return result.change;
}

test('V1: pinned r2 to r1 by rollback stays pinned and records reason and both revisions', () => {
  const result = planManualMove({
    projectKey: KEY,
    status: 'active',
    channel: channel('pinned', 'r2'),
    toReleaseId: 'r1',
    reason: 'rollback',
  });
  assert.deepEqual(changeOf(result), {
    projectKey: KEY,
    channelName: 'production',
    policy: 'pinned',
    fromRelease: 'r2',
    toRelease: 'r1',
    reason: 'rollback',
    fromRevision: 4,
    toRevision: 5,
  });
});

test('V2: latest r2 to r1 by manual move stays latest', () => {
  const result = planManualMove({
    projectKey: KEY,
    status: 'active',
    channel: channel('latest', 'r2'),
    toReleaseId: 'r1',
    reason: 'manual',
  });
  assert.deepEqual(changeOf(result), {
    projectKey: KEY,
    channelName: 'production',
    policy: 'latest',
    fromRelease: 'r2',
    toRelease: 'r1',
    reason: 'manual',
    fromRevision: 4,
    toRevision: 5,
  });
});

test('V3: latest r2 to r1 by rollback stays latest (P3-E6 case)', () => {
  const result = planManualMove({
    projectKey: KEY,
    status: 'active',
    channel: channel('latest', 'r2'),
    toReleaseId: 'r1',
    reason: 'rollback',
  });
  assert.deepEqual(changeOf(result), {
    projectKey: KEY,
    channelName: 'production',
    policy: 'latest',
    fromRelease: 'r2',
    toRelease: 'r1',
    reason: 'rollback',
    fromRevision: 4,
    toRevision: 5,
  });
});

test('V4: manual move on an archived project is refused for both policies', () => {
  for (const policy of ['pinned', 'latest'] as const) {
    const result = planManualMove({
      projectKey: KEY,
      status: 'archived',
      channel: channel(policy, 'r2'),
      toReleaseId: 'r1',
      reason: 'manual',
    });
    assert.deepEqual(result, { ok: false, error: 'project_archived' });
  }
});

test('V5: target equal to the pointer writes nothing', () => {
  for (const policy of ['pinned', 'latest'] as const) {
    const result = planManualMove({
      projectKey: KEY,
      status: 'active',
      channel: channel(policy, 'r2'),
      toReleaseId: 'r2',
      reason: 'manual',
    });
    assert.deepEqual(result, { ok: true, change: null });
  }
});

test('P1: latest to pinned freezes at the current pointer and bumps the revision', () => {
  const result = planPolicyChange({
    projectKey: KEY,
    status: 'active',
    channel: channel('latest', 'r1'),
    policy: 'pinned',
    newestReleaseId: 'r2',
  });
  assert.deepEqual(changeOf(result), {
    projectKey: KEY,
    channelName: 'production',
    policy: 'pinned',
    fromRelease: 'r1',
    toRelease: 'r1',
    reason: 'policy',
    fromRevision: 4,
    toRevision: 5,
  });
});

test('P2: pinned to latest moves the pointer to the newest release', () => {
  const result = planPolicyChange({
    projectKey: KEY,
    status: 'active',
    channel: channel('pinned', 'r1'),
    policy: 'latest',
    newestReleaseId: 'r2',
  });
  assert.deepEqual(changeOf(result), {
    projectKey: KEY,
    channelName: 'production',
    policy: 'latest',
    fromRelease: 'r1',
    toRelease: 'r2',
    reason: 'policy',
    fromRevision: 4,
    toRevision: 5,
  });
});

test('P3: pinned null to latest with no release keeps the pointer null', () => {
  const result = planPolicyChange({
    projectKey: KEY,
    status: 'active',
    channel: channel('pinned', null),
    policy: 'latest',
    newestReleaseId: null,
  });
  assert.deepEqual(changeOf(result), {
    projectKey: KEY,
    channelName: 'production',
    policy: 'latest',
    fromRelease: null,
    toRelease: null,
    reason: 'policy',
    fromRevision: 4,
    toRevision: 5,
  });
});

test('P6: pinned r1 to latest with no newest release never clears the pointer', () => {
  const result = planPolicyChange({
    projectKey: KEY,
    status: 'active',
    channel: channel('pinned', 'r1'),
    policy: 'latest',
    newestReleaseId: null,
  });
  assert.deepEqual(changeOf(result), {
    projectKey: KEY,
    channelName: 'production',
    policy: 'latest',
    fromRelease: 'r1',
    toRelease: 'r1',
    reason: 'policy',
    fromRevision: 4,
    toRevision: 5,
  });
});

test('P4: a policy equal to the current one writes nothing, even when latest is behind', () => {
  const sameLatest = planPolicyChange({
    projectKey: KEY,
    status: 'active',
    channel: channel('latest', 'r1'),
    policy: 'latest',
    newestReleaseId: 'r2',
  });
  const samePinned = planPolicyChange({
    projectKey: KEY,
    status: 'active',
    channel: channel('pinned', 'r1'),
    policy: 'pinned',
    newestReleaseId: 'r2',
  });
  assert.deepEqual(sameLatest, { ok: true, change: null });
  assert.deepEqual(samePinned, { ok: true, change: null });
});

test('P5: policy change on an archived project is refused', () => {
  for (const [from, to] of [
    ['pinned', 'latest'],
    ['latest', 'pinned'],
  ] as const) {
    const result = planPolicyChange({
      projectKey: KEY,
      status: 'archived',
      channel: channel(from, 'r1'),
      policy: to,
      newestReleaseId: 'r2',
    });
    assert.deepEqual(result, { ok: false, error: 'project_archived' });
  }
});

test('channel limit: four names plus one new is ok; five names is limit_reached', () => {
  const four = ['a', 'b', 'c', 'd'];
  const five = ['a', 'b', 'c', 'd', 'e'];
  assert.equal(checkChannelAdd([], 'production'), 'ok');
  assert.equal(checkChannelAdd(four, 'new'), 'ok');
  assert.equal(checkChannelAdd(five, 'new'), 'limit_reached');
});

test('channel name: a duplicate is name_taken, also at the limit (checked first)', () => {
  assert.equal(checkChannelAdd(['a', 'b', 'c', 'd'], 'a'), 'name_taken');
  assert.equal(checkChannelAdd(['a', 'b', 'c', 'd', 'e'], 'e'), 'name_taken');
});

test('create with a release: production latest at r2, revision 1, and a create history row', () => {
  assert.deepEqual(planProjectCreate(KEY, 'r2'), {
    channel: { name: 'production', policy: 'latest', releaseId: 'r2', revision: 1 },
    history: { projectKey: KEY, channelName: 'production', fromRelease: null, toRelease: 'r2', reason: 'create' },
  });
});

test('create with no release: pointer null, revision 1, no history row', () => {
  assert.deepEqual(planProjectCreate(KEY, null), {
    channel: { name: 'production', policy: 'latest', releaseId: null, revision: 1 },
    history: null,
  });
});

test('planners do not mutate their inputs', () => {
  const state = channel('latest', 'r1');
  const names = ['a', 'b'];
  const stateBefore = structuredClone(state);
  const namesBefore = structuredClone(names);
  planManualMove({ projectKey: KEY, status: 'active', channel: state, toReleaseId: 'r2', reason: 'manual' });
  planPolicyChange({ projectKey: KEY, status: 'active', channel: state, policy: 'pinned', newestReleaseId: 'r2' });
  checkChannelAdd(names, 'c');
  assert.deepEqual(state, stateBefore);
  assert.deepEqual(names, namesBefore);
});
