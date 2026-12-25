import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { publishBodySchema, readPublishIdempotencyKey } from '../src/server/releases/publish-body.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { actionHeaders, asStudioRequest, HTTP_TEST_ORIGIN, type SeededSession, seedSession } from './http-test-helpers.ts';
import { baseWorld, expectedChecksum, fakeDb, KEY, releasedWorld, type World } from './release-publish-fixtures.ts';

// S5 P9b: POST /api/studio/releases through the real defineRoute wrapper, over the publish fixtures' fake
// database (the auth fake supplies the sessions; its $transaction runs the publish on the fixture world).
// The route module reads the environment when it loads, so it is imported after the environment is set.

const DB_URL = 'mysql://studio-publish-route-test';
process.env.DATABASE_URL = DB_URL;
process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;

type Handler = (request: never, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const routeFile = fileURLToPath(new URL('../app/api/studio/releases/route.ts', import.meta.url));
const route = (await import(pathToFileURL(routeFile).href)) as { POST: Handler; maxDuration: number };

const CHECKSUM = 'a'.repeat(64);

function publishDb(auth: ReturnType<typeof createAuthTestDb>, world: World, txOptions: unknown[]): StudioDb {
  const publish = fakeDb(world, { txOptions });
  // Only $transaction is taken from the fixture; sessions, CSRF and the other auth reads stay on the auth fake.
  return Object.assign(auth, { $transaction: publish.$transaction }) as unknown as StudioDb;
}

async function withRoute(
  world: World,
  run: (ctx: { owner: SeededSession; editor: SeededSession; txOptions: unknown[] }) => Promise<void>,
) {
  const auth = createAuthTestDb(() => new Date());
  const owner = await seedSession(auth, new Date(), 'owner');
  const editor = await seedSession(auth, new Date(), 'member', { projects: { 'p-alpha': 'editor' } });
  const txOptions: unknown[] = [];
  setSharedStudioDbForTests(publishDb(auth, world, txOptions), DB_URL);
  try {
    await run({ owner, editor, txOptions });
  } finally {
    setSharedStudioDbForTests(undefined);
  }
}

/** `key` is one header value, several (a repeated header), or null for no header. */
function postRequest(session: SeededSession, body: unknown, key: string | string[] | null = KEY): Request {
  const headers = actionHeaders(session.plain, session.csrf);
  if (Array.isArray(key)) for (const value of key) headers.append('idempotency-key', value);
  else if (key !== null) headers.set('idempotency-key', key);
  return asStudioRequest(`${HTTP_TEST_ORIGIN}/api/studio/releases`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  }) as never;
}

function post(request: Request) {
  return route.POST(request as never, { params: Promise.resolve({}) });
}

test('S5 P9b route: the owner publishes a changed set and gets 201 with { id, seq }, no-store, and one release is written', async () => {
  const world = baseWorld();
  await withRoute(world, async ({ owner }) => {
    const response = await post(postRequest(owner, { draftSetChecksum: expectedChecksum(world) }));
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { id: 'rel-1', seq: 1 });
    assert.equal(world.releases.length, 1);
    assert.equal(world.head.seq, 1);
    assert.equal(world.releases[0]!.idempotencyKey, KEY);
    assert.ok(world.channels.every((channel) => channel.releaseId === 'rel-1'), 'every latest channel moves to the release');
  });
});

test('S5 P9b route: the same key and body replays the release: 201 with the same { id, seq } and no second release', async () => {
  const world = baseWorld();
  await withRoute(world, async ({ owner }) => {
    const body = { draftSetChecksum: expectedChecksum(world) };
    const first = await post(postRequest(owner, body));
    const replay = await post(postRequest(owner, body));
    assert.equal(first.status, 201);
    assert.equal(replay.status, 201);
    assert.deepEqual(await replay.json(), { id: 'rel-1', seq: 1 });
    assert.equal(world.releases.length, 1, 'the replay writes nothing');
  });
});

test('S5 P9b route: the same key with a different body is 422 idempotency_mismatch and writes nothing more', async () => {
  const world = baseWorld();
  await withRoute(world, async ({ owner }) => {
    const checksum = expectedChecksum(world);
    assert.equal((await post(postRequest(owner, { draftSetChecksum: checksum }))).status, 201);
    const response = await post(postRequest(owner, { draftSetChecksum: checksum, notes: 'changed' }));
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: { code: 'VALIDATION_ERROR', reason: 'idempotency_mismatch' } });
    assert.equal(world.releases.length, 1);
  });
});

test('S5 P9b route: a checksum that no longer matches the drafts is 409 stale and writes nothing', async () => {
  const world = baseWorld();
  await withRoute(world, async ({ owner, txOptions }) => {
    const response = await post(postRequest(owner, { draftSetChecksum: CHECKSUM }));
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: { code: 'CONFLICT', reason: 'stale' } });
    assert.equal(world.releases.length, 0);
    assert.equal(world.head.seq, 0);
    assert.equal(txOptions.length, 2, 'the sizing read and one publish transaction; the stale answer rolls the publish back');
  });
});

test('S5 P9b route: a set with no change is 422 no_changes and writes nothing', async () => {
  const world = releasedWorld();
  await withRoute(world, async ({ owner }) => {
    const response = await post(postRequest(owner, { draftSetChecksum: expectedChecksum(world) }));
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: { code: 'VALIDATION_ERROR', reason: 'no_changes' } });
    assert.equal(world.releases.length, 1, 'only the release the fixture already had');
  });
});

test('S5 P9b route: an editor is 403 before any read, and an unknown body key is 422 before authorization', async () => {
  const world = baseWorld();
  await withRoute(world, async ({ owner, editor, txOptions }) => {
    const denied = await post(postRequest(editor, { draftSetChecksum: expectedChecksum(world) }));
    assert.equal(denied.status, 403);
    const unknownKey = await post(postRequest(editor, { draftSetChecksum: expectedChecksum(world), extra: true }));
    assert.equal(unknownKey.status, 422, 'the body schema is strict for every signed-in actor');
    const ownerUnknownKey = await post(postRequest(owner, { draftSetChecksum: expectedChecksum(world), force: true }));
    assert.equal(ownerUnknownKey.status, 422);
    assert.equal(txOptions.length, 0, 'no sizing read and no transaction for any of these');
    assert.equal(world.releases.length, 0);
  });
});

test('S5 P9b route: the Idempotency-Key must be exactly one lowercase UUID, else 422 with no transaction', async () => {
  const world = baseWorld();
  const body = { draftSetChecksum: expectedChecksum(world) };
  await withRoute(world, async ({ owner, txOptions }) => {
    const cases: Array<string | string[] | null> = [null, KEY.toUpperCase(), 'not-a-uuid', [KEY, KEY], ''];
    for (const key of cases) {
      const response = await post(postRequest(owner, body, key));
      assert.equal(response.status, 422, `key ${JSON.stringify(key)}`);
      assert.deepEqual(await response.json(), { error: { code: 'VALIDATION_ERROR', reason: 'invalid_body' } });
    }
    assert.equal(txOptions.length, 0, 'the header is checked before the service runs');
    assert.equal(world.releases.length, 0);
  });
});

test('S5 P9b route: maxDuration is 60 and covers the publish worst case (sizing, then attempt, then one retry)', async () => {
  const world = baseWorld();
  await withRoute(world, async ({ owner, txOptions }) => {
    assert.equal(route.maxDuration, 60);
    assert.equal((await post(postRequest(owner, { draftSetChecksum: expectedChecksum(world) }))).status, 201);
    const [sizing, attempt] = txOptions as Array<{ maxWait: number; timeout: number }>;
    assert.ok(sizing && attempt, 'the sizing transaction, then the publish transaction');
    // The service: the sizing read may take maxWait + timeout; the publish attempt may take maxWait + timeout, at most
    // 18 s of timeout; a retry starts only before 15 s have passed (RETRY_WINDOW_MS in publish.ts), so the longest
    // request is the larger of the sizing plus the first attempt, and the window plus the second attempt.
    const retryWindowMs = 15000;
    const worstMs = Math.max(sizing.maxWait + sizing.timeout + attempt.maxWait + attempt.timeout, retryWindowMs + attempt.maxWait + attempt.timeout);
    assert.ok(attempt.timeout <= 18000, 'the transaction timeout is capped at 18 s');
    assert.ok(worstMs <= route.maxDuration * 1000, `worst case ${worstMs} ms within maxDuration`);
  });
});

test('S5 P9b body: the strict schema accepts the checksum and notes, and refuses unknown keys, a bad checksum and long notes', () => {
  const checksum = 'b'.repeat(64);
  assert.equal(publishBodySchema.safeParse({ draftSetChecksum: checksum }).success, true);
  assert.equal(publishBodySchema.safeParse({ draftSetChecksum: checksum, notes: null }).success, true);
  assert.equal(publishBodySchema.safeParse({ draftSetChecksum: checksum, notes: 'First release' }).success, true);
  assert.equal(publishBodySchema.safeParse({ draftSetChecksum: checksum, extra: 1 }).success, false, 'unknown key');
  assert.equal(publishBodySchema.safeParse({}).success, false, 'the checksum is required');
  assert.equal(publishBodySchema.safeParse({ draftSetChecksum: 'B'.repeat(64) }).success, false, 'uppercase hex');
  assert.equal(publishBodySchema.safeParse({ draftSetChecksum: 'b'.repeat(63) }).success, false, 'short hex');
  assert.equal(publishBodySchema.safeParse({ draftSetChecksum: checksum, notes: 7 }).success, false, 'notes must be text');
});

test('S5 P9b body: notes are limited to 2000 characters, counted as the column does (code points, not UTF-16 units)', () => {
  const checksum = 'b'.repeat(64);
  const ok = (notes: string) => publishBodySchema.safeParse({ draftSetChecksum: checksum, notes }).success;
  assert.equal(ok('x'.repeat(2000)), true);
  assert.equal(ok('x'.repeat(2001)), false);
  // 2000 emoji are 4000 UTF-16 units but 2000 characters: the column accepts them, so the schema must too.
  assert.equal(ok('😀'.repeat(2000)), true);
  assert.equal(ok('😀'.repeat(2001)), false);
});

test('S5 P9b header: the Idempotency-Key is one lowercase UUID; anything else is invalid_body and never echoed', () => {
  const read = (value: string | null) => {
    const headers = new Headers();
    if (value !== null) headers.set('idempotency-key', value);
    try {
      return readPublishIdempotencyKey(headers);
    } catch (error) {
      return (error as { reason: string }).reason;
    }
  };
  assert.equal(read(KEY), KEY);
  assert.equal(read(null), 'invalid_body');
  assert.equal(read(KEY.toUpperCase()), 'invalid_body');
  assert.equal(read('6f1c2e9a-0000-4000-8000-00000000000g'), 'invalid_body');
  assert.equal(read('6f1c2e9a0000400080000000000000000'), 'invalid_body');
});
