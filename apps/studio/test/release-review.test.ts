import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { ReleaseDataError } from '../src/server/releases/release-doc.ts';
import { readReleaseReview, readReleaseSnapshot, ReleaseReviewIntegrityError } from '../src/server/releases/review.ts';

// S5 P9a: the review service. The fake transaction answers the publish lock helpers from plain arrays and
// records every call, so a test can prove the read order, that nothing else is called, and that a member is
// refused before any read. Hashes are the design's worked-example literals (S5 R2.1), pinned in release-doc.test.ts.

const SHARED_DOC = {
  schemaVersion: 1,
  values: { 'builder-accent': { light: '#1d4fb8' }, 'builder-space-1': { light: { unit: 'rem', value: 0.25 } } },
};
const ALPHA_DOC = { schemaVersion: 1, values: { 'builder-accent': { dark: '#ff8888', light: '#aa0000' } } };
const SHARED_BLOB = '032c70b409dfb51f2e3498e50840e074138eaf06650bb4b244f6cb7ddd8e5452';
const ALPHA_BLOB = 'cf347542ce2e4ca160ff0cef0b33d30cefddc624a9a62aa8d9208cd95af9ae6e';
const MANIFEST_HASH = '6cbfed61ec364dcba25fb705a4efca5ff15d10f2cbfe0ceaa4ee2b73c3bd3eca';
const DRAFT_SET_HASH = 'e2653f2cec531b81dfb241077324fdf54907a0aadc4e07d2b54eacd7990be25c';

type Head = { releaseId: string | null; seq: number };
type State = {
  head: Head;
  projects: { id: string; key: string; status: string; packageVersion: string | null }[];
  channels: { projectKey: string; channelName: string; releaseId: string | null }[];
  drafts: { id: string; kind: string; scope: string; key: string; doc: unknown; revision: number }[];
  release: { id: string; seq: number; checksum: string; itemCount: number; sizeBytes: number } | null;
  items: { kind: string; scope: string; key: string; blobChecksum: string; doc: unknown }[];
};

const OWNER: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const MEMBER: AuthenticatedActor = { memberId: 'm-member', role: 'member', projects: { 'p-alpha': 'editor' } };

function baseState(overrides: Partial<State> = {}): State {
  return {
    head: { releaseId: null, seq: 0 },
    projects: [
      { id: 'p-alpha', key: 'alpha', status: 'active', packageVersion: '0.2.0' },
      { id: 'p-beta', key: 'beta', status: 'active', packageVersion: '0.2.0' },
    ],
    channels: [
      { projectKey: 'alpha', channelName: 'production', releaseId: null },
      { projectKey: 'beta', channelName: 'production', releaseId: null },
    ],
    drafts: [
      { id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_DOC, revision: 1 },
      { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_DOC, revision: 3 },
    ],
    release: null,
    items: [],
    ...overrides,
  };
}

// A release at seq 1 that holds exactly the worked example, so the drafts equal it (no change).
function releasedState(overrides: Partial<State> = {}): State {
  return baseState({
    head: { releaseId: 'rel-1', seq: 1 },
    release: { id: 'rel-1', seq: 1, checksum: MANIFEST_HASH, itemCount: 2, sizeBytes: 207 },
    items: [
      { kind: 'tokens', scope: 'alpha', key: 'default', blobChecksum: ALPHA_BLOB, doc: ALPHA_DOC },
      { kind: 'tokens', scope: 'shared', key: 'default', blobChecksum: SHARED_BLOB, doc: SHARED_DOC },
    ],
    drafts: [
      { id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_DOC, revision: 1 },
      { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_DOC, revision: 3 },
    ],
    ...overrides,
  });
}

// Every method the review may call, and nothing else: a write has no member to call, so it throws.
function fakeDb(state: State, calls: string[]): StudioDb {
  const tx = {
    async lockExistingReleaseHead() {
      calls.push('lockExistingReleaseHead');
      return state.head;
    },
    async lockAllProjects() {
      calls.push('lockAllProjects');
      return state.projects;
    },
    async lockLatestChannels() {
      calls.push('lockLatestChannels');
      return state.channels;
    },
    async lockAllDrafts() {
      calls.push('lockAllDrafts');
      return state.drafts;
    },
    async lockReleaseById(id: string) {
      calls.push('lockReleaseById');
      return state.release !== null && state.release.id === id ? state.release : null;
    },
    async lockReleaseItems(releaseId: string, itemCount: number) {
      calls.push('lockReleaseItems');
      assert.equal(releaseId, state.release?.id);
      assert.equal(itemCount, state.release?.itemCount);
      return state.items;
    },
  };
  return {
    $transaction: async (fn: (t: StudioTx) => Promise<unknown>) => fn(tx as unknown as StudioTx),
  } as unknown as StudioDb;
}

function pairs(rows: { scope: string; name: string; mode: string; before: string | null; after: string | null }[]) {
  return rows.map((row) => [row.scope, row.name, row.mode, row.before, row.after]);
}

test('S1 worked example: an empty release reviews both drafts with the design literals and the four diff rows', async () => {
  const calls: string[] = [];
  const review = await readReleaseReview({ db: fakeDb(baseState(), calls), actor: OWNER });
  assert.deepEqual(review.head, { seq: 0, releaseId: null });
  assert.equal(review.draftSetChecksum, DRAFT_SET_HASH);
  assert.equal(review.releaseChecksum, MANIFEST_HASH);
  assert.equal(review.itemCount, 2);
  assert.equal(review.sizeBytes, 207);
  assert.deepEqual(
    review.changes.map((change) => [change.scope, change.type, change.draftId, change.revision]),
    [
      ['alpha', 'added', 'd-alpha', 1],
      ['shared', 'added', 'd-shared', 3],
    ],
  );
  assert.deepEqual(pairs(review.diff), [
    ['alpha', 'builder-accent', 'light', null, '#aa0000'],
    ['alpha', 'builder-accent', 'dark', null, '#ff8888'],
    ['shared', 'builder-accent', 'light', null, '#1d4fb8'],
    ['shared', 'builder-space-1', 'light', null, '{"unit":"rem","value":0.25}'],
  ]);
  assert.deepEqual(review.channels, [
    { projectKey: 'alpha', channelName: 'production', releaseId: null },
    { projectKey: 'beta', channelName: 'production', releaseId: null },
  ]);
});

test('S2 writes nothing and reads in publish order: head, projects, channels, drafts (no release calls with no release)', async () => {
  const calls: string[] = [];
  await readReleaseReview({ db: fakeDb(baseState(), calls), actor: OWNER });
  assert.deepEqual(calls, ['lockExistingReleaseHead', 'lockAllProjects', 'lockLatestChannels', 'lockAllDrafts']);

  const releasedCalls: string[] = [];
  await readReleaseReview({ db: fakeDb(releasedState(), releasedCalls), actor: OWNER });
  assert.deepEqual(releasedCalls, [
    'lockExistingReleaseHead',
    'lockAllProjects',
    'lockLatestChannels',
    'lockAllDrafts',
    'lockReleaseById',
    'lockReleaseItems',
  ]);
});

test('S3 a latest channel that would move changes the draft-set checksum; so does repointing one', async () => {
  const plain = await readReleaseReview({ db: fakeDb(baseState({ channels: [] }), []), actor: OWNER });
  const withChannel = await readReleaseReview({ db: fakeDb(baseState(), []), actor: OWNER });
  // The same channel, now pointed at the release the head names: its pointer is in the checksum.
  const repointed = await readReleaseReview({
    db: fakeDb(
      releasedState({
        channels: [
          { projectKey: 'alpha', channelName: 'production', releaseId: 'rel-1' },
          { projectKey: 'beta', channelName: 'production', releaseId: null },
        ],
        drafts: baseState().drafts,
      }),
      [],
    ),
    actor: OWNER,
  });
  assert.notEqual(plain.draftSetChecksum, withChannel.draftSetChecksum, 'a latest channel is in the checksum');
  assert.notEqual(withChannel.draftSetChecksum, repointed.draftSetChecksum, 'the base seq and pointers are in the checksum');
});

test('S4 review and publish read path agree: readReleaseSnapshot gives the checksum the review returns', async () => {
  const state = baseState();
  const review = await readReleaseReview({ db: fakeDb(state, []), actor: OWNER });
  const db = fakeDb(state, []);
  const direct = await db.$transaction(async (tx) => readReleaseSnapshot(tx, await tx.lockExistingReleaseHead()));
  assert.equal(direct.draftSetChecksum, review.draftSetChecksum);
  assert.equal(direct.releaseChecksum, review.releaseChecksum);
  assert.deepEqual(direct.checks, review.checks);
});

test('S5 a member is refused before any read; the refusal does not depend on the data', async () => {
  const calls: string[] = [];
  await assert.rejects(
    readReleaseReview({ db: fakeDb(baseState(), calls), actor: MEMBER }),
    (error: unknown) => error instanceof StudioHandlerError && error.code === 'FORBIDDEN',
  );
  assert.deepEqual(calls, [], 'no lock or read happens for a member');
});

test('S6 an unchanged release has no change, a blocking no_changes check and cannot publish', async () => {
  const review = await readReleaseReview({ db: fakeDb(releasedState(), []), actor: OWNER });
  assert.equal(review.head.seq, 1);
  assert.equal(review.changes.length, 0);
  assert.equal(review.canPublish, false);
  assert.ok(review.checks.blocking.some((issue) => issue.code === 'no_changes'));
});

test('S7 a stored release whose blob does not hash to its checksum fails closed (no review is returned)', async () => {
  const tampered = releasedState({
    items: [
      { kind: 'tokens', scope: 'alpha', key: 'default', blobChecksum: ALPHA_BLOB, doc: ALPHA_DOC },
      { kind: 'tokens', scope: 'shared', key: 'default', blobChecksum: SHARED_BLOB, doc: { ...SHARED_DOC, values: {} } },
    ],
  });
  await assert.rejects(
    readReleaseReview({ db: fakeDb(tampered, []), actor: OWNER }),
    (error: unknown) => error instanceof ReleaseDataError && error.code === 'BLOB_CHECKSUM',
  );
});

test('S8 the latest release must be the one the head names, at the head seq, with a manifest that matches', async () => {
  const wrongManifest = releasedState({
    release: { id: 'rel-1', seq: 1, checksum: '0'.repeat(64), itemCount: 2, sizeBytes: 207 },
  });
  await assert.rejects(
    readReleaseReview({ db: fakeDb(wrongManifest, []), actor: OWNER }),
    (error: unknown) => error instanceof ReleaseReviewIntegrityError,
  );
  // The id column is case-insensitive, so the stored id must match the head exactly.
  const casedId = releasedState({
    release: { id: 'REL-1', seq: 1, checksum: MANIFEST_HASH, itemCount: 2, sizeBytes: 207 },
  });
  await assert.rejects(
    readReleaseReview({ db: fakeDb(casedId, []), actor: OWNER }),
    (error: unknown) => error instanceof ReleaseReviewIntegrityError,
  );
  const wrongSeq = releasedState({ head: { releaseId: 'rel-1', seq: 2 } });
  await assert.rejects(
    readReleaseReview({ db: fakeDb(wrongSeq, []), actor: OWNER }),
    (error: unknown) => error instanceof ReleaseReviewIntegrityError,
  );
});

test('S9 an unreadable stored draft is held and blocks publish; it never reads as a removal', async () => {
  const broken = baseState({
    drafts: [
      { id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_DOC, revision: 1 },
      { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: { schemaVersion: 2 }, revision: 3 },
    ],
  });
  const review = await readReleaseReview({ db: fakeDb(broken, []), actor: OWNER });
  assert.equal(review.canPublish, false);
  assert.ok(review.checks.blocking.some((issue) => issue.code === 'unparseable_doc' && issue.scope === 'shared'));
  assert.ok(!review.changes.some((change) => change.scope === 'shared' && change.type === 'removed'));
});

test('S10 archived projects stay in the full list: a lower declared package version is still warned', async () => {
  const state = baseState({
    projects: [
      { id: 'p-alpha', key: 'alpha', status: 'active', packageVersion: '0.2.0' },
      { id: 'p-gamma', key: 'gamma', status: 'archived', packageVersion: '0.1.0' },
    ],
    channels: [{ projectKey: 'alpha', channelName: 'production', releaseId: null }],
    drafts: [{ id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_DOC, revision: 3 }],
  });
  const review = await readReleaseReview({ db: fakeDb(state, []), actor: OWNER });
  assert.ok(
    review.checks.warnings.some(
      (issue) => issue.code === 'min_package' && issue.projectKey === 'gamma' && issue.declared === '0.1.0',
    ),
  );
});
