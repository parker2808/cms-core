import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isReleaseIntegrityError } from '../src/server/releases/integrity.ts';
import { diffReleases, getRelease, listReleases } from '../src/server/releases/read-releases.ts';
import { hashCanonical } from '../src/server/releases/release-doc.ts';
import { ReleaseReviewIntegrityError } from '../src/server/releases/release-snapshot.ts';
import {
  addRelease,
  ALPHA_VIEWER,
  bytesOf,
  ctxFor,
  DOC_A2,
  DOC_S1,
  emptyWorld,
  fakeDb,
  OWNER,
  SECRET_NOTE,
  standardWorld,
  UNASSIGNED,
} from './release-read-fixtures.ts';

// S5 P10 (design 2.6, P8-R24): the history reads over the fake database (see release-read-fixtures.ts).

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
  assert.deepEqual(world.pageCursors, [null, 2], 'the second page reads below the cursor');
});

test('exactly 20 releases fill one page and have no next page', async () => {
  const world = emptyWorld();
  for (let seq = 1; seq <= 20; seq += 1) addRelease(world, seq, []);
  const page = await listReleases(ctxFor(fakeDb(world), OWNER), { cursor: null });
  assert.equal(page.releases.length, 20);
  assert.equal(page.releases.at(-1)?.seq, 1);
  assert.equal(page.nextCursor, null);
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
