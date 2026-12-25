import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb, StudioTx } from '../src/server/db/studio-db-types.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { hashCanonical, releaseChecksum,ReleaseDataError } from '../src/server/releases/release-doc.ts';
import {
  lockingReleaseReader,
  plainReleaseReader,
  readReleaseSnapshot,
  ReleaseReviewIntegrityError,
} from '../src/server/releases/release-snapshot.ts';
import { readReleaseReview, readReleaseReviewRead } from '../src/server/releases/review.ts';

// S5 P9a: the review service. Design 2.6: the review reads with PLAIN snapshot reads inside one transaction
// and takes no lock. The fake transaction makes that testable: every lock helper THROWS unless the test asks
// for the locking reader, so a review that took a lock turns its test red. Plain reads come from a copy of
// the state taken when the transaction began, so a write made mid-review is invisible (one snapshot).
// Hashes are the design's worked-example literals (S5 R2.1), pinned in release-doc.test.ts.

const SHARED_DOC = {
  schemaVersion: 1,
  values: { 'builder-accent': { light: '#1d4fb8' }, 'builder-space-1': { light: { unit: 'rem', value: 0.25 } } },
};
const ALPHA_DOC = { schemaVersion: 1, values: { 'builder-accent': { dark: '#ff8888', light: '#aa0000' } } };
const GAMMA_DOC = { schemaVersion: 1, values: { 'builder-accent': { light: '#0000aa' } } };
const SHARED_BLOB = '032c70b409dfb51f2e3498e50840e074138eaf06650bb4b244f6cb7ddd8e5452';
const ALPHA_BLOB = 'cf347542ce2e4ca160ff0cef0b33d30cefddc624a9a62aa8d9208cd95af9ae6e';
const MANIFEST_HASH = '6cbfed61ec364dcba25fb705a4efca5ff15d10f2cbfe0ceaa4ee2b73c3bd3eca';
const DRAFT_SET_HASH = 'e2653f2cec531b81dfb241077324fdf54907a0aadc4e07d2b54eacd7990be25c';

type Head = { releaseId: string | null; seq: number };
type Project = { id: string; key: string; status: string; packageVersion: string | null };
type Channel = { projectKey: string; channelName: string; releaseId: string | null; projectStatus: string };
type Draft = { id: string; kind: string; scope: string; key: string; doc: unknown; revision: number };
type Release = { id: string; seq: number; checksum: string; itemCount: number; sizeBytes: number };
type Item = { kind: string; scope: string; key: string; blobChecksum: string; doc: unknown };
type State = {
  head: Head;
  projects: Project[];
  channels: Channel[];
  drafts: Draft[];
  release: Release | null;
  items: Item[];
};

const OWNER: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const MEMBER: AuthenticatedActor = { memberId: 'm-member', role: 'member', projects: { 'p-alpha': 'editor' } };

const ALPHA_DRAFT: Draft = { id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_DOC, revision: 1 };
const SHARED_DRAFT: Draft = { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: SHARED_DOC, revision: 3 };

function baseState(overrides: Partial<State> = {}): State {
  return {
    head: { releaseId: null, seq: 0 },
    projects: [
      { id: 'p-alpha', key: 'alpha', status: 'active', packageVersion: '0.2.0' },
      { id: 'p-beta', key: 'beta', status: 'active', packageVersion: '0.2.0' },
    ],
    channels: [
      { projectKey: 'alpha', channelName: 'production', releaseId: null, projectStatus: 'active' },
      { projectKey: 'beta', channelName: 'production', releaseId: null, projectStatus: 'active' },
    ],
    drafts: [ALPHA_DRAFT, SHARED_DRAFT],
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
    ...overrides,
  });
}

/**
 * A fake database. `calls` records every read. Plain reads answer from a copy taken at BEGIN. Lock helpers
 * answer from the live state only when `locking` is set; otherwise they throw, so a locking read fails the test.
 * `afterFirstPlainRead` runs once against the live state, to model a write that commits mid-review.
 */
function fakeDb(
  live: State,
  options: {
    calls?: string[];
    locking?: boolean;
    afterFirstPlainRead?: (live: State) => void;
    /** Every `channel.findMany` argument, so a test can assert the filter the plain reader sends. */
    channelQueries?: unknown[];
  } = {},
): StudioDb {
  const calls = options.calls ?? [];
  let hookPending = options.afterFirstPlainRead !== undefined;
  const tx = (snap: State) => {
    const plain = (name: string) => {
      calls.push(name);
      // Locking mode is publish: a plain read there would see the start snapshot, not the locked state.
      if (options.locking === true) throw new Error(`plain read ${name} in a publish`);
      if (hookPending) {
        hookPending = false;
        options.afterFirstPlainRead?.(live);
      }
    };
    const lock = (name: string, read: () => unknown) => {
      calls.push(`lock:${name}`);
      if (options.locking !== true) throw new Error(`locking read ${name} in a review`);
      return read();
    };
    const latest = (state: State) =>
      state.channels
        .filter((c) => c.projectStatus === 'active')
        .map((c) => ({ projectKey: c.projectKey, channelName: c.channelName, releaseId: c.releaseId }));
    return {
      // plain snapshot reads
      async readReleaseHead() {
        plain('readReleaseHead');
        return snap.head;
      },
      project: {
        async findMany() {
          plain('project.findMany');
          return snap.projects.map(({ key, status, packageVersion }) => ({ key, status, packageVersion }));
        },
      },
      channel: {
        async findMany(args?: unknown) {
          plain('channel.findMany');
          options.channelQueries?.push(args);
          return snap.channels
            .filter((c) => c.projectStatus === 'active')
            .map((c) => ({ name: c.channelName, releaseId: c.releaseId, project: { key: c.projectKey } }));
        },
      },
      draft: {
        async findMany() {
          plain('draft.findMany');
          return snap.drafts;
        },
      },
      async readReleaseById(id: string) {
        plain('readReleaseById');
        return snap.release !== null && snap.release.id === id ? snap.release : null;
      },
      async readReleaseItems() {
        plain('readReleaseItems');
        return snap.items;
      },
      // locking reads: publish only
      lockReleaseHead: async () => lock('lockReleaseHead', () => live.head),
      lockAllProjects: async () => lock('lockAllProjects', () => live.projects),
      lockLatestChannels: async () => lock('lockLatestChannels', () => latest(live)),
      lockAllDrafts: async () => lock('lockAllDrafts', () => live.drafts),
      lockReleaseById: async (id: string) =>
        lock('lockReleaseById', () => (live.release !== null && live.release.id === id ? live.release : null)),
      lockReleaseItems: async () => lock('lockReleaseItems', () => live.items),
    };
  };
  return {
    $transaction: async (fn: (t: StudioTx) => Promise<unknown>) => {
      // One snapshot per transaction: a copy of the live state taken at BEGIN.
      const snap = JSON.parse(JSON.stringify(live)) as State;
      return fn(tx(snap) as unknown as StudioTx);
    },
  } as unknown as StudioDb;
}

function pairs(rows: { scope: string; name: string; mode: string; before: string | null; after: string | null }[]) {
  return rows.map((row) => [row.scope, row.name, row.mode, row.before, row.after]);
}

test('S1 worked example: an empty release reviews both drafts with the design literals and the four diff rows', async () => {
  const review = await readReleaseReview({ db: fakeDb(baseState()), actor: OWNER });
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

test('S2 no locking read: the review uses plain reads only, in head, projects, channels, drafts order', async () => {
  const calls: string[] = [];
  await readReleaseReview({ db: fakeDb(baseState(), { calls }), actor: OWNER });
  assert.deepEqual(calls, ['readReleaseHead', 'project.findMany', 'channel.findMany', 'draft.findMany']);

  const releasedCalls: string[] = [];
  await readReleaseReview({ db: fakeDb(releasedState(), { calls: releasedCalls }), actor: OWNER });
  assert.deepEqual(releasedCalls, [
    'readReleaseHead',
    'project.findMany',
    'channel.findMany',
    'draft.findMany',
    'readReleaseById',
    'readReleaseItems',
  ]);
  assert.ok(
    [...calls, ...releasedCalls].every((name) => !name.startsWith('lock:')),
    'no lock helper is called',
  );
});

test('S5 U1b the sample documents come from the same plain read: before the latest release, after the next snapshot', async () => {
  const calls: string[] = [];
  const { review, sample } = await readReleaseReviewRead({ db: fakeDb(baseState(), { calls }), actor: OWNER });
  assert.deepEqual(calls, ['readReleaseHead', 'project.findMany', 'channel.findMany', 'draft.findMany']);
  assert.deepEqual(sample.before, [], 'no release yet: nothing before');
  assert.deepEqual(
    sample.after.map((row) => [row.kind, row.scope, row.key, row.doc]),
    [
      ['tokens', 'alpha', 'default', ALPHA_DOC],
      ['tokens', 'shared', 'default', SHARED_DOC],
    ],
  );
  assert.equal(review.changes.length, 2, 'the same review as readReleaseReview');

  const releasedCalls: string[] = [];
  const released = await readReleaseReviewRead({ db: fakeDb(releasedState(), { calls: releasedCalls }), actor: OWNER });
  assert.deepEqual(
    released.sample.before.map((row) => [row.scope, row.doc]),
    [
      ['alpha', ALPHA_DOC],
      ['shared', SHARED_DOC],
    ],
  );
  assert.deepEqual(
    released.sample.after.map((row) => [row.scope, row.doc]),
    [
      ['alpha', ALPHA_DOC],
      ['shared', SHARED_DOC],
    ],
  );
  assert.deepEqual(releasedCalls.slice(0, 4), ['readReleaseHead', 'project.findMany', 'channel.findMany', 'draft.findMany']);
});

test('S5 U1b a member gets the same FORBIDDEN from the sample read, with no read', async () => {
  const calls: string[] = [];
  await assert.rejects(
    readReleaseReviewRead({ db: fakeDb(baseState(), { calls }), actor: MEMBER }),
    (error: unknown) => error instanceof StudioHandlerError && error.code === 'FORBIDDEN',
  );
  assert.deepEqual(calls, []);
});

test('S3 one consistent snapshot: a draft that commits after the transaction began is not in the review', async () => {
  const calls: string[] = [];
  const late: Draft = {
    id: 'd-late',
    kind: 'tokens',
    scope: 'alpha',
    key: 'default',
    doc: { schemaVersion: 1, values: { 'builder-accent': { light: '#000000' } } },
    revision: 9,
  };
  const live = baseState();
  const db = fakeDb(live, {
    calls,
    afterFirstPlainRead: (state) => {
      state.drafts.push(late);
    },
  });
  const review = await readReleaseReview({ db, actor: OWNER });
  assert.ok(live.drafts.some((draft) => draft.id === 'd-late'), 'the write did commit to the live state');
  assert.ok(!review.changes.some((change) => change.draftId === 'd-late'), 'the review does not see it');
  assert.equal(review.draftSetChecksum, DRAFT_SET_HASH, 'the checksum is the one for the state at BEGIN');
  assert.deepEqual(calls, ['readReleaseHead', 'project.findMany', 'channel.findMany', 'draft.findMany']);
});

test('S4 the two readers agree: publish (locking) and review (plain) compute the same checksums and checks', async () => {
  const state = baseState();
  const review = await readReleaseReview({ db: fakeDb(state), actor: OWNER });
  const locking = await fakeDb(state, { locking: true }).$transaction(async (tx) =>
    readReleaseSnapshot(lockingReleaseReader(tx)),
  );
  const plain = await fakeDb(state).$transaction(async (tx) => readReleaseSnapshot(plainReleaseReader(tx)));
  assert.equal(locking.draftSetChecksum, review.draftSetChecksum);
  assert.equal(plain.draftSetChecksum, review.draftSetChecksum);
  assert.equal(locking.releaseChecksum, review.releaseChecksum);
  assert.deepEqual(locking.checks, review.checks);
  assert.deepEqual(plain.checks, review.checks);
});

test('S13 the locking reader makes exactly the six lock reads, in publish order (release row after the other locks)', async () => {
  const calls: string[] = [];
  await fakeDb(releasedState(), { calls, locking: true }).$transaction(async (tx) =>
    readReleaseSnapshot(lockingReleaseReader(tx)),
  );
  assert.deepEqual(calls, [
    'lock:lockReleaseHead',
    'lock:lockAllProjects',
    'lock:lockLatestChannels',
    'lock:lockAllDrafts',
    'lock:lockReleaseById',
    'lock:lockReleaseItems',
  ]);

  const emptyCalls: string[] = [];
  await fakeDb(baseState(), { calls: emptyCalls, locking: true }).$transaction(async (tx) =>
    readReleaseSnapshot(lockingReleaseReader(tx)),
  );
  assert.deepEqual(emptyCalls, [
    'lock:lockReleaseHead',
    'lock:lockAllProjects',
    'lock:lockLatestChannels',
    'lock:lockAllDrafts',
  ]);
});

test('S14 the plain reader asks only for latest channels of active projects, in the query itself', async () => {
  const queries: unknown[] = [];
  await fakeDb(baseState(), { channelQueries: queries }).$transaction(async (tx) =>
    readReleaseSnapshot(plainReleaseReader(tx)),
  );
  assert.equal(queries.length, 1);
  assert.deepEqual((queries[0] as { where: unknown }).where, { policy: 'latest', project: { status: 'active' } });
});

test('S15 the fake refuses a plain read inside a publish transaction (the mode is checked both ways)', async () => {
  await assert.rejects(
    fakeDb(baseState(), { locking: true }).$transaction(async (tx) => readReleaseSnapshot(plainReleaseReader(tx))),
    /plain read readReleaseHead in a publish/,
  );
});

test('S5 a member is refused before any read; the refusal does not depend on the data', async () => {
  const calls: string[] = [];
  await assert.rejects(
    readReleaseReview({ db: fakeDb(baseState(), { calls }), actor: MEMBER }),
    (error: unknown) => error instanceof StudioHandlerError && error.code === 'FORBIDDEN',
  );
  assert.deepEqual(calls, [], 'no read happens for a member');
});

test('S6 an unchanged release has no change, a blocking no_changes check and cannot publish', async () => {
  const review = await readReleaseReview({ db: fakeDb(releasedState()), actor: OWNER });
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
    readReleaseReview({ db: fakeDb(tampered), actor: OWNER }),
    (error: unknown) => error instanceof ReleaseDataError && error.code === 'BLOB_CHECKSUM',
  );
});

test('S8 integrity failures carry their stable codes: head, release row and manifest are each checked', async () => {
  const codeOf = async (state: State) => {
    try {
      await readReleaseReview({ db: fakeDb(state), actor: OWNER });
    } catch (error) {
      return error instanceof ReleaseReviewIntegrityError ? error.code : `other:${String(error)}`;
    }
    return 'no error';
  };
  const wrongManifest = releasedState({
    release: { id: 'rel-1', seq: 1, checksum: '0'.repeat(64), itemCount: 2, sizeBytes: 207 },
  });
  assert.equal(await codeOf(wrongManifest), 'RELEASE_MANIFEST_MISMATCH');
  // The id column is case-insensitive, so the stored id must match the head exactly.
  const casedId = releasedState({
    release: { id: 'REL-1', seq: 1, checksum: MANIFEST_HASH, itemCount: 2, sizeBytes: 207 },
  });
  assert.equal(await codeOf(casedId), 'RELEASE_HEAD_MISMATCH');
  const wrongSeq = releasedState({ head: { releaseId: 'rel-1', seq: 2 } });
  assert.equal(await codeOf(wrongSeq), 'RELEASE_HEAD_MISMATCH');
  const seqWithoutRelease = baseState({ head: { releaseId: null, seq: 3 } });
  assert.equal(await codeOf(seqWithoutRelease), 'RELEASE_HEAD_MISMATCH');
});

test('S9 an unreadable stored draft is held and blocks publish; it never reads as a removal', async () => {
  const broken = baseState({
    drafts: [ALPHA_DRAFT, { ...SHARED_DRAFT, doc: { schemaVersion: 2 } }],
  });
  const review = await readReleaseReview({ db: fakeDb(broken), actor: OWNER });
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
    channels: [{ projectKey: 'alpha', channelName: 'production', releaseId: null, projectStatus: 'active' }],
    drafts: [SHARED_DRAFT],
  });
  const review = await readReleaseReview({ db: fakeDb(state), actor: OWNER });
  assert.ok(
    review.checks.warnings.some(
      (issue) => issue.code === 'min_package' && issue.projectKey === 'gamma' && issue.declared === '0.1.0',
    ),
  );
});

test('S11 an archived project keeps its released items: they are carried, its draft is ignored, the manifest is unchanged', async () => {
  // The release holds alpha, shared and gamma. Gamma is archived, and its draft has been edited since.
  const gammaBlob = hashCanonical(GAMMA_DOC);
  const items: Item[] = [
    { kind: 'tokens', scope: 'alpha', key: 'default', blobChecksum: ALPHA_BLOB, doc: ALPHA_DOC },
    { kind: 'tokens', scope: 'gamma', key: 'default', blobChecksum: gammaBlob, doc: GAMMA_DOC },
    { kind: 'tokens', scope: 'shared', key: 'default', blobChecksum: SHARED_BLOB, doc: SHARED_DOC },
  ];
  const manifest = releaseChecksum(items.map((i) => ({ kind: i.kind, scope: i.scope, key: i.key, checksum: i.blobChecksum })));
  const state = baseState({
    head: { releaseId: 'rel-1', seq: 1 },
    release: { id: 'rel-1', seq: 1, checksum: manifest, itemCount: 3, sizeBytes: 300 },
    projects: [
      { id: 'p-alpha', key: 'alpha', status: 'active', packageVersion: '0.2.0' },
      { id: 'p-gamma', key: 'gamma', status: 'archived', packageVersion: '0.2.0' },
    ],
    channels: [{ projectKey: 'alpha', channelName: 'production', releaseId: 'rel-1', projectStatus: 'active' }],
    drafts: [
      ALPHA_DRAFT,
      SHARED_DRAFT,
      { id: 'd-gamma', kind: 'tokens', scope: 'gamma', key: 'default', doc: { schemaVersion: 1, values: {} }, revision: 4 },
    ],
    items,
  });
  const review = await readReleaseReview({ db: fakeDb(state), actor: OWNER });
  assert.ok(!review.changes.some((change) => change.scope === 'gamma'), 'the archived draft is not a change');
  assert.ok(!review.diff.some((row) => row.scope === 'gamma'), 'and not in the diff');
  assert.equal(review.releaseChecksum, manifest, 'gamma is carried, so the proposed manifest equals the stored one');
  assert.equal(review.changes.length, 0);
});

test('S12 the draft set varies only with the latest channel: the same channel repointed changes only the checksum', async () => {
  const unpointed = releasedState({
    channels: [
      { projectKey: 'alpha', channelName: 'production', releaseId: null, projectStatus: 'active' },
      { projectKey: 'beta', channelName: 'production', releaseId: null, projectStatus: 'active' },
    ],
  });
  const pointed = releasedState({
    channels: [
      { projectKey: 'alpha', channelName: 'production', releaseId: 'rel-1', projectStatus: 'active' },
      { projectKey: 'beta', channelName: 'production', releaseId: null, projectStatus: 'active' },
    ],
  });
  const a = await readReleaseReview({ db: fakeDb(unpointed), actor: OWNER });
  const b = await readReleaseReview({ db: fakeDb(pointed), actor: OWNER });
  assert.deepEqual(a.changes, b.changes, 'same changes');
  assert.deepEqual(a.diff, b.diff, 'same diff');
  assert.deepEqual(a.checks, b.checks, 'same checks');
  assert.equal(a.releaseChecksum, b.releaseChecksum, 'same release manifest');
  assert.notEqual(a.draftSetChecksum, b.draftSetChecksum, 'the channel pointer is in the draft-set checksum');

  const withoutChannel = await readReleaseReview({
    db: fakeDb(releasedState({ channels: [] })),
    actor: OWNER,
  });
  assert.notEqual(a.draftSetChecksum, withoutChannel.draftSetChecksum, 'a latest channel is in the draft-set checksum');
});
