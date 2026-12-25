import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb } from '../src/server/db/index.ts';
import { readOwnerReleaseActions } from '../src/server/releases/release-actions-read.ts';
import { draftSetChecksum, hashCanonical, type LatestChannel, releaseChecksum } from '../src/server/releases/release-doc.ts';

// S5 U4: the owner's read for the rollback and restore dialogs. The read reuses the review's checksum and reads every
// channel (archived and pinned too) with its revision and the seq of the release it points at. A member gets FORBIDDEN
// before any read. The fake transaction honours the `where` clauses the review reader uses (latest, active).

const OWNER: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const MEMBER: AuthenticatedActor = { memberId: 'm-none', role: 'member', projects: {} };

type ChannelRow = {
  name: string;
  policy: string;
  releaseId: string | null;
  revision: number;
  projectKey: string;
  projectStatus: string;
};

const HEAD_DOC = { schemaVersion: 1, values: { 'builder-accent': { light: '#aa0000' } } };

/**
 * `head` makes the head name a release with one stored item. `tampered` stores a blob checksum that is not the
 * document's hash: the review's read of the latest release then fails its integrity check (BLOB_CHECKSUM).
 */
function fakeDb(options: {
  projects: Array<{ key: string; status: string }>;
  channels: ChannelRow[];
  releases: Array<{ id: string; seq: number }>;
  head?: { id: string; seq: number; tampered: boolean };
}) {
  const counter = { transactions: 0 };
  const order: string[] = [];
  const headItems =
    options.head === undefined
      ? []
      : [
          {
            kind: 'tokens',
            scope: 'alpha',
            key: 'default',
            doc: HEAD_DOC,
            blobChecksum: options.head.tampered ? 'f'.repeat(64) : hashCanonical(HEAD_DOC),
          },
        ];
  const headChecksum = releaseChecksum(
    headItems.map((item) => ({ kind: item.kind, scope: item.scope, key: item.key, checksum: item.blobChecksum })),
  );
  const tx = {
    readReleaseHead: async () => {
      // The review's read starts with the head; the channel read never does. The order is what the test checks.
      order.push('review');
      return options.head === undefined ? { releaseId: null, seq: 0 } : { releaseId: options.head.id, seq: options.head.seq };
    },
    readReleaseById: async (id: string) =>
      options.head !== undefined && id === options.head.id
        ? { id, seq: options.head.seq, checksum: headChecksum, itemCount: headItems.length, sizeBytes: 0 }
        : null,
    readReleaseItems: async () => headItems,
    readReleaseRecord: async (id: string) => options.releases.find((release) => release.id === id) ?? null,
    project: {
      findMany: async () =>
        options.projects.map((project) => ({ ...project, name: project.key, packageVersion: null })),
    },
    channel: {
      findMany: async (args?: { where?: { policy?: string } }) => {
        if (args?.where === undefined) order.push('channels');
        const rows = options.channels.filter((row) =>
          args?.where === undefined
            ? true
            : row.policy === 'latest' && row.projectStatus === 'active',
        );
        return rows.map((row) => ({
          name: row.name,
          policy: row.policy,
          releaseId: row.releaseId,
          revision: row.revision,
          project: { key: row.projectKey, status: row.projectStatus },
        }));
      },
    },
    // With a head, its one item needs its draft (a previous item with no draft is MISSING_DRAFT); the draft matches the item.
    draft: {
      findMany: async () =>
        options.head === undefined
          ? []
          : [{ id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', doc: HEAD_DOC, revision: 1 }],
    },
  };
  const db = {
    $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => {
      counter.transactions += 1;
      return fn(tx);
    },
  };
  return { db: db as unknown as StudioDb, counter, order };
}

const channels: ChannelRow[] = [
  { name: 'production', policy: 'latest', releaseId: null, revision: 1, projectKey: 'alpha', projectStatus: 'active' },
  { name: 'staging', policy: 'pinned', releaseId: 'rel-11', revision: 2, projectKey: 'alpha', projectStatus: 'active' },
  { name: 'production', policy: 'latest', releaseId: 'rel-12', revision: 3, projectKey: 'beta-kit', projectStatus: 'active' },
  { name: 'production', policy: 'latest', releaseId: 'rel-12', revision: 9, projectKey: 'gamma', projectStatus: 'archived' },
  { name: 'preview', policy: 'pinned', releaseId: 'rel-99', revision: 4, projectKey: 'beta-kit', projectStatus: 'active' },
];
const projects = [
  { key: 'alpha', status: 'active' },
  { key: 'beta-kit', status: 'active' },
  { key: 'gamma', status: 'archived' },
];
const releases = [
  { id: 'rel-11', seq: 11 },
  { id: 'rel-12', seq: 12 },
];

test('the owner read carries the review checksum and every channel with its revision and release seq', async () => {
  const { db, counter } = fakeDb({ projects, channels, releases });
  const read = await readOwnerReleaseActions({ db, actor: OWNER });

  const latestActive: LatestChannel[] = [
    { projectKey: 'alpha', channelName: 'production', releaseId: null },
    { projectKey: 'beta-kit', channelName: 'production', releaseId: 'rel-12' },
  ];
  assert.equal(read.draftSetChecksum, draftSetChecksum({ baseSeq: 0, checksumDrafts: [], channels: latestActive }));

  assert.deepEqual(read.projects, projects);
  assert.equal(read.channels.length, 5, 'pinned and archived channels are read too');
  const byKey = Object.fromEntries(read.channels.map((row) => [`${row.projectKey}/${row.name}`, row]));
  assert.deepEqual(byKey['alpha/staging'], {
    projectKey: 'alpha',
    projectStatus: 'active',
    name: 'staging',
    policy: 'pinned',
    releaseId: 'rel-11',
    releaseSeq: 11,
    revision: 2,
  });
  assert.equal(byKey['alpha/production']?.releaseSeq, null, 'no release pointer has no seq');
  assert.equal(byKey['gamma/production']?.projectStatus, 'archived');
  assert.equal(byKey['beta-kit/preview']?.releaseSeq, null, 'a pointer to a row that cannot be read has no seq');
  assert.equal(counter.transactions, 2, 'one review transaction and one channel transaction');
});

test('a member is refused before any read', async () => {
  const { db, counter } = fakeDb({ projects, channels, releases });
  await assert.rejects(readOwnerReleaseActions({ db, actor: MEMBER }), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'FORBIDDEN');
    return true;
  });
  assert.equal(counter.transactions, 0);
});

test('the review checksum is read before the channels (P3: the drafts read is first, its failure never reorders the channels)', async () => {
  const { db, order } = fakeDb({ projects, channels, releases });
  await readOwnerReleaseActions({ db, actor: OWNER });
  assert.deepEqual(order, ['review', 'channels']);
});

test('a healthy latest release gives the checksum and no integrity code', async () => {
  const { db } = fakeDb({ projects, channels, releases, head: { id: 'rel-12', seq: 12, tampered: false } });
  const read = await readOwnerReleaseActions({ db, actor: OWNER });
  assert.equal(read.draftsIntegrityCode, null);
  assert.equal(typeof read.draftSetChecksum, 'string');
});

test('an integrity failure of the latest release leaves rollback readable: the channels are read, restore has no checksum', async () => {
  // Item 1: the review's integrity failure used to fail the whole read, so both dialogs said the channels could not be read.
  const { db, counter } = fakeDb({ projects, channels, releases, head: { id: 'rel-12', seq: 12, tampered: true } });
  const read = await readOwnerReleaseActions({ db, actor: OWNER });
  assert.equal(read.draftSetChecksum, null, 'restore has no checksum to send');
  assert.equal(read.draftsIntegrityCode, 'BLOB_CHECKSUM', 'the code is kept for the page to log, never a value');
  assert.equal(read.channels.length, 5, 'every channel is still read, so rollback still has its options');
  assert.equal(read.projects.length, 3);
  assert.equal(counter.transactions, 2, 'the channel transaction and the review transaction both ran');
});
