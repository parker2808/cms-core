import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { actionHeaders, asStudioRequest, HTTP_TEST_ORIGIN, type SeededSession, seedSession } from './http-test-helpers.ts';
import { addRelease, emptyWorld, fakeDb, standardWorld, type World } from './release-read-fixtures.ts';

// S5 P10: the three history routes through the real defineRoute wrapper and the auth harness. The reads run on the
// shared read fixture (release-read-fixtures.ts) through the auth fake's $transaction. The route modules read the
// environment when they load, so they are imported after it is set.

const DB_URL = 'mysql://studio-read-route-test';
process.env.DATABASE_URL = DB_URL;
process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;

type Handler = (request: never, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const moduleAt = (path: string) => import(pathToFileURL(fileURLToPath(new URL(path, import.meta.url))).href);
const list = (await moduleAt('../app/api/studio/releases/route.ts')) as { GET: Handler };
const detail = (await moduleAt('../app/api/studio/releases/[id]/route.ts')) as { GET: Handler };
const diff = (await moduleAt('../app/api/studio/releases/[id]/diff/[other]/route.ts')) as { GET: Handler };

function readDb(auth: ReturnType<typeof createAuthTestDb>, world: World): StudioDb {
  // Only $transaction is taken from the fixture; sessions and the other auth reads stay on the auth fake.
  return Object.assign(auth, { $transaction: fakeDb(world).$transaction }) as unknown as StudioDb;
}

async function withOwner(world: World, run: (owner: SeededSession) => Promise<void>) {
  const auth = createAuthTestDb(() => new Date());
  const owner = await seedSession(auth, new Date(), 'owner');
  setSharedStudioDbForTests(readDb(auth, world), DB_URL);
  try {
    await run(owner);
  } finally {
    setSharedStudioDbForTests(undefined);
  }
}

function getRequest(session: SeededSession, path: string): Request {
  return asStudioRequest(`${HTTP_TEST_ORIGIN}${path}`, {
    method: 'GET',
    headers: actionHeaders(session.plain, session.csrf),
  }) as never;
}

test('S5 P10 route: GET one release answers 200 no-store with its own id, seq and visible items', async () => {
  await withOwner(standardWorld(), async (owner) => {
    const response = await detail.GET(getRequest(owner, '/api/studio/releases/rel-2') as never, {
      params: Promise.resolve({ id: 'rel-2' }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = (await response.json()) as { id: string; seq: number; notes: string; items: Array<{ scope: string }> };
    assert.equal(body.id, 'rel-2');
    assert.equal(body.seq, 2);
    assert.equal(body.notes, 'Second release');
    assert.deepEqual(body.items.map((item) => item.scope), ['alpha', 'beta-kit', 'shared']);
  });
});

test('S5 P10 route: the diff reads [id] as before and [other] as after, so the ids are not swapped', async () => {
  await withOwner(standardWorld(), async (owner) => {
    const forward = await diff.GET(getRequest(owner, '/api/studio/releases/rel-1/diff/rel-2') as never, {
      params: Promise.resolve({ id: 'rel-1', other: 'rel-2' }),
    });
    assert.equal(forward.status, 200);
    const forwardBody = (await forward.json()) as { before: { id: string }; after: { id: string }; rows: Array<{ before: string | null; after: string | null }> };
    assert.equal(forwardBody.before.id, 'rel-1');
    assert.equal(forwardBody.after.id, 'rel-2');
    assert.equal(forwardBody.rows[0]?.before, '#aa0000', 'rel-1 holds the old accent');
    assert.equal(forwardBody.rows[0]?.after, '#bb0000', 'rel-2 holds the new accent');

    const backward = await diff.GET(getRequest(owner, '/api/studio/releases/rel-2/diff/rel-1') as never, {
      params: Promise.resolve({ id: 'rel-2', other: 'rel-1' }),
    });
    assert.equal(backward.status, 200);
    const backwardBody = (await backward.json()) as { before: { id: string }; rows: Array<{ before: string | null; after: string | null }> };
    assert.equal(backwardBody.before.id, 'rel-2');
    assert.equal(backwardBody.rows[0]?.before, '#bb0000');
    assert.equal(backwardBody.rows[0]?.after, '#aa0000');
  });
});

test('S5 P10 route: the list passes the cursor to the page read and answers the page below it', async () => {
  const world = emptyWorld();
  for (let seq = 1; seq <= 21; seq += 1) addRelease(world, seq, []);
  await withOwner(world, async (owner) => {
    const first = await list.GET(getRequest(owner, '/api/studio/releases') as never, { params: Promise.resolve({}) });
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as { releases: Array<{ seq: number }>; nextCursor: number | null };
    assert.equal(firstBody.releases.length, 20);
    assert.equal(firstBody.nextCursor, 2);

    const below = await list.GET(getRequest(owner, '/api/studio/releases?cursor=5') as never, { params: Promise.resolve({}) });
    assert.equal(below.status, 200);
    const belowBody = (await below.json()) as { releases: Array<{ seq: number }>; nextCursor: number | null };
    assert.deepEqual(belowBody.releases.map((r) => r.seq), [4, 3, 2, 1], 'the cursor reached the query: rows below 5 only');
    assert.equal(belowBody.nextCursor, null);
    assert.deepEqual(world.pageCursors, [null, 5]);
  });
});
