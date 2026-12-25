import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { canonicalStringify } from '@parker2808/cms-core/release';

import type { StudioDb } from '../src/server/db/index.ts';
import { StudioHandlerError } from '../src/server/projects/service-error.ts';
import { type PublishCtx,publishRelease } from '../src/server/releases/publish.ts';
import { publishBodyHash, ReleaseDataError } from '../src/server/releases/release-doc.ts';
import { ReleaseReviewIntegrityError } from '../src/server/releases/release-snapshot.ts';
import {
  ALPHA_BLOB,
  ALPHA_DOC,
  baseWorld,
  clockAt,
  expectedChecksum,
  fakeDb,
  KEY,
  MANIFEST_HASH,
  MEMBER,
  OWNER,
  releasedWorld,
  SHARED_BLOB,
  SHARED_DOC,
  T0,
  type World,
} from './release-publish-fixtures.ts';

// S5 P7: publishRelease. Every test runs against the fake database in release-publish-fixtures.ts. The
// checksums are the design's literals (release-doc.test.ts pins them), so these tests exercise the service,
// not the hashing. The helpers are real code paths, not mocks: the snapshot, checks and move all run.

const PLACEHOLDER = '1'.repeat(64);

function ctxFor(db: unknown, now?: () => Date, actor = OWNER): PublishCtx {
  return {
    db: db as StudioDb,
    actor,
    requestId: 'req-1',
    clientIp: null,
    now: now ?? (() => new Date(T0)),
  };
}

function body(checksum: string, notes?: string | null) {
  return { idempotencyKey: KEY, draftSetChecksum: checksum, notes };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail('expected the publish to reject');
}

function assertHandlerError(error: unknown, code: string, reason?: string) {
  assert.ok(error instanceof StudioHandlerError, `expected StudioHandlerError, got ${String(error)}`);
  assert.equal(error.code, code);
  assert.equal(error.reason, reason ?? null);
}

test('P1 a member is refused before any read, sizing or transaction', async () => {
  const world = baseWorld();
  const txOptions: unknown[] = [];
  const error = await rejectionOf(
    publishRelease(ctxFor(fakeDb(world, { txOptions }), undefined, MEMBER), body(expectedChecksum(world))),
  );
  assertHandlerError(error, 'FORBIDDEN');
  assert.deepEqual(world.log, []);
  assert.equal(txOptions.length, 0);
});

test('P19 an input the schema refuses is 422 invalid_body before any read, sizing or transaction', async () => {
  const world = baseWorld();
  const txOptions: unknown[] = [];
  const error = await rejectionOf(
    publishRelease(ctxFor(fakeDb(world, { txOptions })), {
      idempotencyKey: 'NOT-A-LOWERCASE-UUID',
      draftSetChecksum: expectedChecksum(world),
    }),
  );
  assertHandlerError(error, 'VALIDATION_ERROR', 'invalid_body');
  assert.equal(txOptions.length, 0);
  assert.deepEqual(world.log, []);
});

test('P2 the first publish: head lock first, the review reads in order, and every write once, with the full project list', async () => {
  const world = baseWorld();
  const txOptions: unknown[] = [];
  const result = await publishRelease(
    ctxFor(fakeDb(world, { txOptions })),
    body(expectedChecksum(world)),
  );
  assert.deepEqual(result, { id: 'rel-1', seq: 1, replayed: false });
  assert.deepEqual(world.log, [
    'lock:lockReleaseHead',
    'lock:lockReleaseByIdempotencyKey',
    'lock:lockReleaseHead',
    'lock:lockAllProjects',
    'lock:lockLatestChannels',
    'lock:lockAllDrafts',
    'itemBlob.createMany',
    'release.create',
    'releaseItem.createMany',
    'lock:lockReleaseItems',
    'releaseProjectChecksum.createMany',
    'advanceReleaseHead',
    'auditLog.create',
    'moveLatestChannels',
    'channelMove.createMany',
    'enqueueOutbox',
  ]);
  // S6 P7: one release.published scope for the new release, enqueued after the moves in the same transaction.
  assert.deepEqual(world.outboxScopes, [{ event: 'release.published', releaseId: 'rel-1' }]);
  // The sizing count (drafts 2 + latest channels 2) sets the timeout: 10000 + 10 * 4.
  assert.equal(txOptions.length, 2, 'sizing, then the publish transaction');
  assert.deepEqual(txOptions[1], { maxWait: 5000, timeout: 10040 });

  const [created] = world.releaseCreated as Array<Record<string, unknown>>;
  assert.equal(created?.seq, 1);
  assert.equal(created?.checksum, MANIFEST_HASH);
  assert.equal(created?.minPackage, '0.2.0');
  assert.equal(created?.notes, null);
  assert.equal(created?.itemCount, 2);
  assert.equal(
    created?.sizeBytes,
    Buffer.byteLength(canonicalStringify(ALPHA_DOC), 'utf8') + Buffer.byteLength(canonicalStringify(SHARED_DOC), 'utf8'),
  );
  assert.equal(created?.bodyHash, publishBodyHash({ draftSetChecksum: expectedChecksum(baseWorld()) }));

  assert.equal(world.blobs[ALPHA_BLOB] !== undefined, true);
  assert.equal(world.blobs[SHARED_BLOB] !== undefined, true);
  assert.deepEqual(world.head, { releaseId: 'rel-1', seq: 1 });
  assert.deepEqual(
    world.releaseChecksums.map((row) => row.projectKey).sort(),
    ['alpha', 'beta', 'gamma', 'shared'],
    'the archived project gamma keeps a checksum row',
  );
  assert.deepEqual(
    world.audits.map((row) => [row.action, row.outcome, row.targetId, row.requestId]),
    [['release.publish', 'ok', 'rel-1', 'req-1']],
  );
  assert.deepEqual(world.audits[0]?.meta, { releaseId: 'rel-1', seq: 1, itemCount: 2, movedChannels: 2 });
  assert.deepEqual(
    world.channels.map((channel) => channel.releaseId),
    ['rel-1', 'rel-1'],
  );
  assert.deepEqual(
    world.channelMoves.map((row) => [row.fromRelease, row.toRelease, row.reason, row.auditId]),
    [
      [null, 'rel-1', 'publish', 'audit-1'],
      [null, 'rel-1', 'publish', 'audit-1'],
    ],
  );
});

test('P3 a replayed key with the same body returns the stored release and writes nothing, even before the draft check', async () => {
  const stored = releasedWorld({
    releases: [
      {
        id: 'rel-1',
        seq: 1,
        checksum: MANIFEST_HASH,
        itemCount: 2,
        sizeBytes: 207,
        idempotencyKey: KEY,
        bodyHash: publishBodyHash({ draftSetChecksum: PLACEHOLDER }),
        notes: null,
      },
    ],
  });
  // The drafts no longer match the body's checksum. A retry must still get its release back, not a 409.
  const result = await publishRelease(ctxFor(fakeDb(stored)), body(PLACEHOLDER));
  assert.deepEqual(result, { id: 'rel-1', seq: 1, replayed: true });
  assert.equal(stored.log.includes('release.create'), false);
  assert.equal(stored.log.includes('advanceReleaseHead'), false);
});

test('P4 a key reused with a different body is refused as idempotency_mismatch and writes nothing', async () => {
  const world = releasedWorld({
    releases: [
      {
        id: 'rel-1',
        seq: 1,
        checksum: MANIFEST_HASH,
        itemCount: 2,
        sizeBytes: 207,
        idempotencyKey: KEY,
        bodyHash: publishBodyHash({ draftSetChecksum: PLACEHOLDER }),
        notes: null,
      },
    ],
  });
  const error = await rejectionOf(publishRelease(ctxFor(fakeDb(world)), body(PLACEHOLDER, 'other notes')));
  assertHandlerError(error, 'VALIDATION_ERROR', 'idempotency_mismatch');
  assert.equal(world.log.includes('release.create'), false);
});

test('P5 a draft checksum that no longer matches is 409 stale, and nothing is written', async () => {
  const world = baseWorld();
  const error = await rejectionOf(publishRelease(ctxFor(fakeDb(world)), body(PLACEHOLDER)));
  assertHandlerError(error, 'CONFLICT', 'stale');
  assert.equal(world.log.at(-1), 'rollback');
  assert.equal(world.releases.length, 0);
});

test('P6 a blocking check other than no_changes is 422 checks_failed', async () => {
  const world = baseWorld({
    drafts: [
      { id: 'd-alpha', kind: 'tokens', scope: 'alpha', key: 'default', doc: ALPHA_DOC, revision: 1 },
      { id: 'd-shared', kind: 'tokens', scope: 'shared', key: 'default', doc: { schemaVersion: 2 }, revision: 3 },
    ],
  });
  const error = await rejectionOf(publishRelease(ctxFor(fakeDb(world)), body(expectedChecksum(world))));
  assertHandlerError(error, 'VALIDATION_ERROR', 'checks_failed');
  assert.equal(world.releases.length, 0);
});

test('P7 no draft change is 422 no_changes, also when the latest channels lag (no channel-only publish)', async () => {
  const world = releasedWorld();
  // Both latest channels still point at null while the release exists: a lag the checksum sees, but not a change.
  const error = await rejectionOf(publishRelease(ctxFor(fakeDb(world)), body(expectedChecksum(world))));
  assertHandlerError(error, 'VALIDATION_ERROR', 'no_changes');
  assert.equal(world.releases.length, 1);
});

test('P8 a stored blob that does not hash to its checksum is an integrity failure: rollback, then OpsError and audit, then the error', async () => {
  const world = baseWorld();
  const db = fakeDb(world, { corruptReadBack: true });
  const error = await rejectionOf(publishRelease(ctxFor(db), body(expectedChecksum(world))));
  assert.ok(error instanceof ReleaseDataError);
  assert.equal(error.code, 'BLOB_CHECKSUM');

  const rollback = world.log.indexOf('rollback');
  const ops = world.log.indexOf('opsError.create');
  assert.ok(rollback >= 0 && ops > rollback, 'the OpsError row is written after the rollback');
  assert.equal(world.releases.length, 0, 'the failed release did not commit');
  assert.deepEqual(world.head, { releaseId: null, seq: 0 });
  assert.equal(world.opsErrors.length, 1);
  assert.deepEqual(
    [world.opsErrors[0]?.route, world.opsErrors[0]?.code, world.opsErrors[0]?.message],
    ['releases', 'RELEASE_INTEGRITY', 'release integrity check failed'],
  );
  assert.deepEqual(
    world.audits.map((row) => [row.action, row.outcome, row.actorId, row.requestId, row.meta]),
    [['release.integrity_failed', 'error', 'm-owner', 'req-1', { seq: 0 }]],
  );
});

test('P9 a tampered previous blob is an integrity failure that records the head seq it read', async () => {
  const world = releasedWorld({ blobs: { [ALPHA_BLOB]: { tampered: true }, [SHARED_BLOB]: SHARED_DOC } });
  const error = await rejectionOf(publishRelease(ctxFor(fakeDb(world)), body(PLACEHOLDER)));
  assert.ok(error instanceof ReleaseDataError);
  assert.equal(error.code, 'BLOB_CHECKSUM');
  assert.equal(world.opsErrors.length, 1);
  assert.deepEqual(world.audits[0]?.meta, { seq: 1 });
});

test('P10 a head that names a missing release is an integrity failure (RELEASE_HEAD_MISMATCH), not a 409', async () => {
  const world = releasedWorld({ head: { releaseId: 'rel-9', seq: 1 } });
  const error = await rejectionOf(publishRelease(ctxFor(fakeDb(world)), body(PLACEHOLDER)));
  assert.ok(error instanceof ReleaseReviewIntegrityError);
  assert.equal(error.code, 'RELEASE_HEAD_MISMATCH');
  assert.equal(world.opsErrors.length, 1);
  assert.deepEqual(world.audits[0]?.meta, { seq: 1 });
});

test('P11 a previous item with no draft is a data error, not an integrity failure: no OpsError, no audit', async () => {
  const world = releasedWorld({ drafts: [baseWorld().drafts[1]!] });
  const error = await rejectionOf(publishRelease(ctxFor(fakeDb(world)), body(PLACEHOLDER)));
  assert.ok(error instanceof ReleaseDataError);
  assert.equal(error.code, 'MISSING_DRAFT');
  assert.equal(world.opsErrors.length, 0);
  assert.equal(world.audits.length, 0);
});

test('P12 a failed audit append rolls back the release, blobs, items, head and channel moves together', async () => {
  const world = baseWorld();
  const error = await rejectionOf(
    publishRelease(ctxFor(fakeDb(world, { failOn: { 'auditLog.create': [new Error('boom')] } })), body(expectedChecksum(world))),
  );
  assert.equal((error as Error).message, 'boom');
  assert.equal(world.releases.length, 0);
  assert.equal(world.items.length, 0);
  assert.equal(Object.keys(world.blobs).length, 0);
  assert.equal(world.channelMoves.length, 0);
  assert.deepEqual(world.head, { releaseId: null, seq: 0 });
  assert.equal(world.channels.every((channel) => channel.releaseId === null), true);
  assert.equal(world.opsErrors.length, 0, 'an ordinary failure is not an integrity failure');
});

test('P12b (S6 P7) a failed Outbox enqueue rolls back the whole publish: no release, no moves, no head, no scope kept', async () => {
  const world = baseWorld();
  const error = await rejectionOf(
    publishRelease(ctxFor(fakeDb(world, { failOn: { enqueueOutbox: [new Error('outbox down')] } })), body(expectedChecksum(world))),
  );
  assert.equal((error as Error).message, 'outbox down');
  assert.equal(world.releases.length, 0);
  assert.equal(world.items.length, 0);
  assert.equal(Object.keys(world.blobs).length, 0);
  assert.equal(world.channelMoves.length, 0);
  assert.deepEqual(world.head, { releaseId: null, seq: 0 });
  assert.equal(world.channels.every((channel) => channel.releaseId === null), true);
  assert.deepEqual(world.outboxScopes, []);
  assert.equal(world.opsErrors.length, 0, 'an ordinary failure is not an integrity failure');
});

test('P13 a duplicate seq or key on insert is a lost race: 409 stale', async () => {
  const world = baseWorld();
  const dup = Object.assign(new Error('duplicate'), { code: 'P2002' });
  const error = await rejectionOf(
    publishRelease(ctxFor(fakeDb(world, { failOn: { 'release.create': [dup] } })), body(expectedChecksum(world))),
  );
  assertHandlerError(error, 'CONFLICT', 'stale');
});

test('P14 a busy first attempt is retried once and succeeds', async () => {
  const world = baseWorld();
  const txOptions: unknown[] = [];
  const busy = Object.assign(new Error('lock wait'), { code: '1213' });
  const result = await publishRelease(
    ctxFor(fakeDb(world, { txOptions, beginErrors: [busy] })),
    body(expectedChecksum(world)),
  );
  assert.equal(result.seq, 1);
  assert.equal(txOptions.length, 3, 'sizing, the busy attempt, the retry');
});

test('P15 a busy error that remains after the retry is 409 busy', async () => {
  const world = baseWorld();
  const txOptions: unknown[] = [];
  const busy = () => Object.assign(new Error('lock wait'), { code: '1205' });
  const error = await rejectionOf(
    publishRelease(ctxFor(fakeDb(world, { txOptions, beginErrors: [busy(), busy()] })), body(expectedChecksum(world))),
  );
  assertHandlerError(error, 'CONFLICT', 'busy');
  assert.equal(txOptions.length, 3, 'exactly one retry');
});

test('P16 P2028 is busy and is never retried', async () => {
  const world = baseWorld();
  const txOptions: unknown[] = [];
  const error = await rejectionOf(
    publishRelease(
      ctxFor(fakeDb(world, { txOptions, beginErrors: [Object.assign(new Error('timeout'), { code: 'P2028' })] })),
      body(expectedChecksum(world)),
    ),
  );
  assertHandlerError(error, 'CONFLICT', 'busy');
  assert.equal(txOptions.length, 2, 'sizing and one attempt only');
});

test('P17 no retry once the retry window has passed (15 s)', async () => {
  const world = baseWorld();
  const txOptions: unknown[] = [];
  const error = await rejectionOf(
    publishRelease(
      ctxFor(
        fakeDb(world, { txOptions, beginErrors: [Object.assign(new Error('lock wait'), { code: '1213' })] }),
        clockAt({ count: 0 }, 2, 16000),
      ),
      body(expectedChecksum(world)),
    ),
  );
  assertHandlerError(error, 'CONFLICT', 'busy');
  assert.equal(txOptions.length, 2, 'the clock says the retry no longer fits');
});

test('P18 a second publish chains from the first: seq 2, the previous items are read locked, and the latest channels move from rel-1', async () => {
  const world = baseWorld();
  const db = fakeDb(world);
  await publishRelease(ctxFor(db), body(expectedChecksum(world)));
  world.drafts[0] = {
    id: 'd-alpha',
    kind: 'tokens',
    scope: 'alpha',
    key: 'default',
    doc: { schemaVersion: 1, values: { 'builder-space-1': { light: { unit: 'rem', value: 0.75 } } } },
    revision: 2,
  };
  world.log.length = 0;
  const second = await publishRelease(ctxFor(db), { ...body(expectedChecksum(world as World)), idempotencyKey: randomUUID() });
  assert.deepEqual(second, { id: 'rel-2', seq: 2, replayed: false });
  assert.ok(world.log.indexOf('lock:lockReleaseItems') < world.log.indexOf('release.create'), 'previous items are read before the new release is written');
  assert.deepEqual(
    world.channelMoves.slice(2).map((row) => [row.fromRelease, row.toRelease]),
    [
      ['rel-1', 'rel-2'],
      ['rel-1', 'rel-2'],
    ],
  );
});
