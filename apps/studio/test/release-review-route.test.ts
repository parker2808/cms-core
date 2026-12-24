import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';
import { createAuthTestDb } from './auth-fixtures.ts';
import { actionHeaders, asStudioRequest, HTTP_TEST_ORIGIN, type SeededSession, seedSession } from './http-test-helpers.ts';

// S5 P9a: the review route, through the real defineRoute wrapper. The storage is the auth fake plus a review
// transaction whose head points at a release row that does not exist (an integrity failure), or whose
// snapshot is empty. The route module reads the environment when it loads, so it is imported after it is set.

const DB_URL = 'mysql://studio-review-route-test';
process.env.DATABASE_URL = DB_URL;
process.env.STUDIO_ORIGIN = HTTP_TEST_ORIGIN;

type Handler = (request: never, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const routeFile = fileURLToPath(new URL('../app/api/studio/review/route.ts', import.meta.url));
const route = (await import(pathToFileURL(routeFile).href)) as { GET: Handler };

function reviewDb(auth: ReturnType<typeof createAuthTestDb>, headReleaseId: string | null, counter: { transactions: number }): StudioDb {
  const review = {
    async readReleaseHead() {
      return headReleaseId === null ? { releaseId: null, seq: 0 } : { releaseId: headReleaseId, seq: 1 };
    },
    project: { async findMany() { return []; } },
    channel: { async findMany() { return []; } },
    draft: { async findMany() { return []; } },
    async readReleaseById() { return null; },
    async readReleaseItems() { return []; },
  };
  const authTransaction = auth.$transaction.bind(auth);
  return Object.assign(auth, {
    $transaction: (fn: (tx: object) => Promise<unknown>, options?: { maxWait?: number; timeout?: number }) => {
      counter.transactions += 1;
      return authTransaction((tx) => fn(Object.assign(tx, review)), options);
    },
  }) as unknown as StudioDb;
}

async function withRoute(
  headReleaseId: string | null,
  run: (ctx: { session: SeededSession; counter: { transactions: number } }) => Promise<void>,
) {
  const auth = createAuthTestDb(() => new Date());
  const session = await seedSession(auth, new Date(), 'owner');
  const counter = { transactions: 0 };
  setSharedStudioDbForTests(reviewDb(auth, headReleaseId, counter), DB_URL);
  try {
    await run({ session, counter });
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

test('S5 P9a route: an integrity failure answers the generic 500 with no internal text, and logs only the code', async () => {
  await withRoute('rel-missing', async ({ session }) => {
    const lines: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    let response: Response;
    try {
      response = await route.GET(getRequest(session, '/api/studio/review') as never, {
        params: Promise.resolve({}),
      });
    } finally {
      process.stdout.write = write;
    }
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.text();
    assert.ok(!/rel-missing|MISMATCH|RELEASE|integrity|release/i.test(body), `no internal text in the 500 body: ${body}`);

    const logged = lines.join('');
    assert.ok(logged.includes('"event":"studio.release.integrity"'), logged);
    // The stable code without its RELEASE_ prefix: the logger redacts 20+ character identifiers as tokens.
    assert.ok(logged.includes('"code":"HEAD_MISMATCH"'), logged);
    assert.ok(!logged.includes('rel-missing'), 'the log carries the code, never a value');
  });
});

test('S5 P9a route: an unknown query parameter is 422 and no transaction starts', async () => {
  await withRoute(null, async ({ session, counter }) => {
    const response = await route.GET(getRequest(session, '/api/studio/review?x=1') as never, {
      params: Promise.resolve({}),
    });
    assert.equal(response.status, 422);
    assert.equal(counter.transactions, 0, 'validation runs before any read');
  });
});

test('S5 P9a route: an empty release answers 200 with no-store JSON', async () => {
  await withRoute(null, async ({ session, counter }) => {
    const response = await route.GET(getRequest(session, '/api/studio/review') as never, {
      params: Promise.resolve({}),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = (await response.json()) as { head: unknown; canPublish: boolean };
    assert.deepEqual(body.head, { releaseId: null, seq: 0 });
    assert.equal(body.canPublish, false);
    assert.equal(counter.transactions, 1, 'one read-only transaction');
  });
});
