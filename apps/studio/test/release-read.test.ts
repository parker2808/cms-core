import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalStringify } from '@parker2808/cms-core/release';

import type { AuthenticatedActor } from '../src/server/auth/policy.ts';
import type { StudioDb } from '../src/server/db/index.ts';
import { wrapPrismaClientAsStudioDb } from '../src/server/db/wrap-studio-db.ts';
import { isReleaseIntegrityError } from '../src/server/releases/integrity.ts';
import {
  diffReleases,
  getRelease,
  listReleases,
  type ReleaseReadCtx,
} from '../src/server/releases/read-releases.ts';
import { hashCanonical, releaseChecksum } from '../src/server/releases/release-doc.ts';
import { ReleaseReviewIntegrityError } from '../src/server/releases/release-snapshot.ts';

// S5 P10 (design 2.6, P8-R24): the history reads over a fake database. The fake runs each transaction on the
// world itself (reads only), records the order of rollbacks and OpsError rows, and lets a test tamper with a stored
// blob, a manifest or a count to reach the integrity path.

const T0 = Date.UTC(2026, 11, 25, 10, 0, 0);
const DOC_A1 = { schemaVersion: 1, values: { 'builder-accent': { light: '#aa0000' } } };
const DOC_A2 = { schemaVersion: 1, values: { 'builder-accent': { light: '#bb0000', dark: '#ff8888' } } };
const DOC_B1 = { schemaVersion: 1, values: { 'builder-accent': { light: '#101010' } } };
const DOC_B2 = { schemaVersion: 1, values: { 'builder-accent': { light: '#202020' } } };
const DOC_S1 = { schemaVersion: 1, values: { 'builder-accent': { light: '#303030' } } };
const SECRET_NOTE = 'Secret launch note for the beta kit';

const OWNER: AuthenticatedActor = { memberId: 'm-owner', role: 'owner', projects: {} };
const ALPHA_VIEWER: AuthenticatedActor = { memberId: 'm-alpha', role: 'member', projects: { 'p-alpha': 'viewer' } };
const UNASSIGNED: AuthenticatedActor = { memberId: 'm-none', role: 'member', projects: {} };

type ReleaseRow = {
  id: string;
  seq: number;
  checksum: string;
  notes: string | null;
  minPackage: string;
  itemCount: number;
  sizeBytes: number;
  createdById: string;
  createdAt: Date;
};
type ItemRow = { releaseId: string; kind: string; scope: string; key: string; blobChecksum: string };
type ChannelRow = { projectId: string; projectKey: string; name: string; policy: string; releaseId: string | null };
type World = {
  projects: Array<{ id: string; key: string }>;
  channels: ChannelRow[];
  releases: ReleaseRow[];
  items: ItemRow[];
  blobs: Record<string, unknown>;
  log: string[];
  audits: Array<Record<string, unknown>>;
  opsErrors: Array<Record<string, unknown>>;
  txOptions: unknown[];
};

function emptyWorld(): World {
  return {
    projects: [
      { id: 'p-alpha', key: 'alpha' },
      { id: 'p-beta', key: 'beta-kit' },
    ],
    channels: [],
    releases: [],
    items: [],
    blobs: {},
    log: [],
    audits: [],
    opsErrors: [],
    txOptions: [],
  };
}

function bytesOf(doc: unknown): number {
  return Buffer.byteLength(canonicalStringify(doc), 'utf8');
}

/** Stores one release with its items (scope and doc) and the checksum and size the publish would write. */
function addRelease(world: World, seq: number, items: Array<{ scope: string; doc: unknown }>, notes: string | null = null) {
  const id = `rel-${seq}`;
  const rows: ItemRow[] = items.map(({ scope, doc }) => {
    const blobChecksum = hashCanonical(doc);
    world.blobs[blobChecksum] = doc;
    return { releaseId: id, kind: 'tokens', scope, key: 'default', blobChecksum };
  });
  world.items.push(...rows);
  const release: ReleaseRow = {
    id,
    seq,
    checksum: releaseChecksum(rows.map((row) => ({ kind: row.kind, scope: row.scope, key: row.key, checksum: row.blobChecksum }))),
    notes,
    minPackage: '0.2.0',
    itemCount: rows.length,
    sizeBytes: items.reduce((sum, item) => sum + bytesOf(item.doc), 0),
    createdById: 'm-owner',
    createdAt: new Date(T0 + seq * 60_000),
  };
  world.releases.push(release);
  return release;
}

function readTx(world: World) {
  return {
    project: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        world.projects.filter((p) => where.id.in.includes(p.id)).map((p) => ({ id: p.id, key: p.key })),
    },
    channel: {
      findMany: async ({ where }: { where: { releaseId: { in: string[] }; projectId?: { in: string[] } } }) =>
        world.channels
          .filter(
            (c) =>
              c.releaseId !== null &&
              where.releaseId.in.includes(c.releaseId) &&
              (where.projectId === undefined || where.projectId.in.includes(c.projectId)),
          )
          .map((c) => ({ name: c.name, policy: c.policy, releaseId: c.releaseId, project: { key: c.projectKey } })),
    },
    readReleasePage: async (beforeSeq: number | null) =>
      world.releases
        .filter((r) => beforeSeq === null || r.seq < beforeSeq)
        .sort((a, b) => b.seq - a.seq)
        .slice(0, 21)
        .map((r) => ({ ...r })),
    // The id column is case-insensitive, so the fake matches case-insensitively too; the service must compare exactly.
    readReleaseRecord: async (id: string) =>
      world.releases.find((r) => r.id.toLowerCase() === id.toLowerCase()) ?? null,
    readReleaseItems: async (releaseId: string, itemCount: number) => {
      const rows = world.items.filter((i) => i.releaseId === releaseId);
      if (rows.length !== itemCount) {
        throw Object.assign(new Error('release items: row count differs from itemCount'), {
          code: 'RELEASE_ITEMS_MISMATCH',
        });
      }
      return rows.map((r) => ({ kind: r.kind, scope: r.scope, key: r.key, blobChecksum: r.blobChecksum, doc: world.blobs[r.blobChecksum] }));
    },
  };
}

function fakeDb(world: World): StudioDb {
  const noop = () => Promise.resolve(undefined);
  const anyDelegate = new Proxy({}, { get: () => noop });
  const opsError = {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      world.log.push('opsError.create');
      world.opsErrors.push(data);
      return data;
    },
  };
  const client = new Proxy(
    {},
    { get: (_target, prop) => (prop === 'opsError' ? opsError : prop === '$disconnect' ? noop : anyDelegate) },
  );
  const studio = wrapPrismaClientAsStudioDb(client as never);
  return Object.assign(studio, {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>, options?: unknown) => {
      world.txOptions.push(options);
      try {
        return await fn(readTx(world));
      } catch (error) {
        world.log.push('rollback');
        throw error;
      }
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        world.log.push('audit.create');
        world.audits.push(data);
        return { id: `audit-${String(world.audits.length)}` };
      },
    },
  }) as unknown as StudioDb;
}

function ctxFor(db: StudioDb, actor: AuthenticatedActor): ReleaseReadCtx {
  return { db, actor, requestId: 'req-read', clientIp: null, route: '/test/releases' };
}

/** The standard world: release 1 and release 2, with alpha, beta-kit and shared items, and a channel on each. */
function standardWorld(): World {
  const world = emptyWorld();
  addRelease(
    world,
    1,
    [
      { scope: 'alpha', doc: DOC_A1 },
      { scope: 'beta-kit', doc: DOC_B1 },
      { scope: 'shared', doc: DOC_S1 },
    ],
    SECRET_NOTE,
  );
  addRelease(
    world,
    2,
    [
      { scope: 'alpha', doc: DOC_A2 },
      { scope: 'beta-kit', doc: DOC_B2 },
      { scope: 'shared', doc: DOC_S1 },
    ],
    'Second release',
  );
  world.channels.push(
    { projectId: 'p-alpha', projectKey: 'alpha', name: 'production', policy: 'latest', releaseId: 'rel-2' },
    { projectId: 'p-beta', projectKey: 'beta-kit', name: 'production', policy: 'latest', releaseId: 'rel-2' },
    { projectId: 'p-beta', projectKey: 'beta-kit', name: 'preview', policy: 'pinned', releaseId: 'rel-1' },
  );
  return world;
}

test('owner list: newest first, owner-only fields present, channels of every project', async () => {
  const world = standardWorld();
  const page = await listReleases(ctxFor(fakeDb(world), OWNER), { cursor: null });
  assert.deepEqual(page.releases.map((r) => r.seq), [2, 1]);
  assert.equal(page.nextCursor, null);
  const [second, first] = page.releases;
  assert.equal(second?.notes, 'Second release');
  assert.equal(second?.createdById, 'm-owner');
  assert.equal(typeof second?.checksum, 'string');
  assert.equal(second?.itemCount, 3);
  assert.deepEqual(second?.channels.map((c) => [c.projectKey, c.name]), [
    ['alpha', 'production'],
    ['beta-kit', 'production'],
  ]);
  assert.deepEqual(first?.channels, [{ projectKey: 'beta-kit', name: 'preview', policy: 'pinned' }]);
});

test('viewer of alpha: no beta key, note, count or channel in list, detail or diff (P8-R24)', async () => {
  const world = standardWorld();
  const db = fakeDb(world);
  const ctx = ctxFor(db, ALPHA_VIEWER);

  const list = await listReleases(ctx, { cursor: null });
  const detail = await getRelease(ctx, 'rel-1');
  const diff = await diffReleases(ctx, 'rel-1', 'rel-2');
  for (const body of [list, detail, diff]) {
    const text = JSON.stringify(body);
    assert.equal(text.includes('beta-kit'), false, 'no beta project key');
    assert.equal(text.includes(SECRET_NOTE), false, 'no beta note');
    assert.equal(text.includes('Second release'), false, 'no note of any release');
    assert.equal(text.includes('"checksum"'), false, 'no release checksum');
    assert.equal(text.includes('m-owner'), false, 'no createdById');
  }
  // Counts are of the visible items only: shared and alpha.
  const [second, first] = list.releases;
  assert.equal(second?.itemCount, 2);
  assert.equal(second?.sizeBytes, bytesOf(DOC_A2) + bytesOf(DOC_S1));
  assert.equal(first?.itemCount, 2);
  // Channels of beta are not listed: alpha's production channel is on release 2 only.
  assert.deepEqual(second?.channels.map((c) => c.projectKey), ['alpha']);
  assert.deepEqual(first?.channels, []);
});

test('viewer detail and diff: only visible items, and the changed count is taken after the filter', async () => {
  const world = standardWorld();
  const ctx = ctxFor(fakeDb(world), ALPHA_VIEWER);

  const detail = await getRelease(ctx, 'rel-2');
  assert.deepEqual(detail.items.map((i) => i.scope), ['alpha', 'shared']);
  assert.equal('notes' in detail, false);
  assert.equal('checksum' in detail, false);
  assert.equal('createdById' in detail, false);

  const diff = await diffReleases(ctx, 'rel-1', 'rel-2');
  assert.equal(diff.changedItems, 1, 'beta changed too, but a viewer of alpha does not count it');
  assert.deepEqual(
    diff.rows.map((r) => [r.scope, r.name, r.mode, r.before, r.after]),
    [
      ['alpha', 'builder-accent', 'light', '#aa0000', '#bb0000'],
      ['alpha', 'builder-accent', 'dark', null, '#ff8888'],
    ],
  );
});

test('owner diff: every changed item, in (kind, scope, key) order, with the flat rows', async () => {
  const world = standardWorld();
  const diff = await diffReleases(ctxFor(fakeDb(world), OWNER), 'rel-1', 'rel-2');
  assert.equal(diff.changedItems, 2);
  assert.deepEqual(diff.before, { id: 'rel-1', seq: 1 });
  assert.deepEqual(diff.after, { id: 'rel-2', seq: 2 });
  assert.deepEqual(
    diff.rows.map((r) => [r.scope, r.mode, r.before, r.after]),
    [
      ['alpha', 'light', '#aa0000', '#bb0000'],
      ['alpha', 'dark', null, '#ff8888'],
      ['beta-kit', 'light', '#101010', '#202020'],
    ],
  );
});

test('an unknown release, an id that differs in case, and an unassigned member are all 404', async () => {
  const world = standardWorld();
  const db = fakeDb(world);
  const notFound = (error: unknown) => (error as { code?: string }).code === 'NOT_FOUND';
  await assert.rejects(getRelease(ctxFor(db, OWNER), 'rel-9'), notFound);
  await assert.rejects(getRelease(ctxFor(db, OWNER), 'REL-1'), notFound);
  await assert.rejects(diffReleases(ctxFor(db, OWNER), 'rel-1', 'rel-9'), notFound);
  await assert.rejects(listReleases(ctxFor(db, UNASSIGNED), { cursor: null }), notFound);
  await assert.rejects(getRelease(ctxFor(db, UNASSIGNED), 'rel-1'), notFound);
});

test('the list is one transaction of plain reads with the read options', async () => {
  const world = standardWorld();
  await listReleases(ctxFor(fakeDb(world), OWNER), { cursor: null });
  assert.deepEqual(world.txOptions, [{ maxWait: 5000, timeout: 10000 }]);
});

test('pages are cursor by seq: 20 per page, newest first, nextCursor is the last seq shown', async () => {
  const world = emptyWorld();
  for (let seq = 1; seq <= 21; seq += 1) addRelease(world, seq, []);
  const db = fakeDb(world);
  const first = await listReleases(ctxFor(db, OWNER), { cursor: null });
  assert.equal(first.releases.length, 20);
  assert.equal(first.releases[0]?.seq, 21);
  assert.equal(first.nextCursor, 2);
  const second = await listReleases(ctxFor(db, OWNER), { cursor: first.nextCursor });
  assert.deepEqual(second.releases.map((r) => r.seq), [1]);
  assert.equal(second.nextCursor, null);
});

test('a stored blob that does not hash to its checksum is an integrity failure: rollback, then OpsError and audit', async () => {
  const world = standardWorld();
  world.blobs[hashCanonical(DOC_A2)] = { tampered: true };
  const db = fakeDb(world);
  await assert.rejects(getRelease(ctxFor(db, OWNER), 'rel-2'), (error) => isReleaseIntegrityError(error) && (error as { code: string }).code === 'BLOB_CHECKSUM');
  assert.equal(world.opsErrors.length, 1);
  assert.deepEqual(
    [world.opsErrors[0]?.route, world.opsErrors[0]?.code, world.opsErrors[0]?.message],
    ['releases', 'RELEASE_INTEGRITY', 'release integrity check failed'],
  );
  assert.equal(world.audits[0]?.action, 'release.integrity_failed');
  assert.deepEqual(world.audits[0]?.meta, { seq: 2 });
  assert.ok(world.log.indexOf('rollback') < world.log.indexOf('opsError.create'), 'the rows follow the rollback');
});

test('a tampered manifest checksum or total size is an integrity failure, for the list as for the detail', async () => {
  const world = standardWorld();
  const release = world.releases.find((r) => r.id === 'rel-1');
  assert.ok(release);
  release.checksum = 'f'.repeat(64);
  const db = fakeDb(world);
  await assert.rejects(getRelease(ctxFor(db, OWNER), 'rel-1'), (error) => error instanceof ReleaseReviewIntegrityError && error.code === 'RELEASE_MANIFEST_MISMATCH');
  await assert.rejects(listReleases(ctxFor(db, OWNER), { cursor: null }), (error) => error instanceof ReleaseReviewIntegrityError);

  const sized = standardWorld();
  const sizedRelease = sized.releases.find((r) => r.id === 'rel-2');
  assert.ok(sizedRelease);
  sizedRelease.sizeBytes += 1;
  await assert.rejects(diffReleases(ctxFor(fakeDb(sized), OWNER), 'rel-1', 'rel-2'), (error) => error instanceof ReleaseReviewIntegrityError);
});

test('a release whose item rows do not match its itemCount is an integrity failure', async () => {
  const world = standardWorld();
  const release = world.releases.find((r) => r.id === 'rel-2');
  assert.ok(release);
  release.itemCount += 1;
  await assert.rejects(getRelease(ctxFor(fakeDb(world), OWNER), 'rel-2'), (error) => isReleaseIntegrityError(error));
  assert.equal(world.opsErrors.length, 1);
});
