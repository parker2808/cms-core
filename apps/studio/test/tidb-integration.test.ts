import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GET as healthGET } from '../app/api/health/route.ts';
import { createDb } from '../src/server/db/index.ts';
import { setSharedStudioDbForTests } from '../src/server/db/studio-db-singleton.ts';
import {
  assertPrismaMigrateDeployIsIdempotent,
  assertTiDbSchemaAndMemberRoundTrip,
  readPrismaSchemaForTiDbIntegration,
} from './tidb-integration-probes.ts';

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';
const HEALTH_SHA = '0123456789abcdef0123456789abcdef01234567';

/** P10-R21 row 14: after migrate deploy on the throwaway DB, GET /api/health answers 200. */
async function assertHealthOkOnMigratedDb(db: ReturnType<typeof createDb>, url: string) {
  const env = process.env as Record<string, string | undefined>;
  const saved = { DATABASE_URL: env.DATABASE_URL, VERCEL_GIT_COMMIT_SHA: env.VERCEL_GIT_COMMIT_SHA };
  env.DATABASE_URL = url;
  env.VERCEL_GIT_COMMIT_SHA = HEALTH_SHA;
  setSharedStudioDbForTests(db, url);
  try {
    const res = await healthGET();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { ok: true, version: '0123456', db: 'ok', migrations: 'ok' });
  } finally {
    setSharedStudioDbForTests(undefined);
    for (const key of ['DATABASE_URL', 'VERCEL_GIT_COMMIT_SHA'] as const) {
      if (saved[key] === undefined) delete env[key];
      else env[key] = saved[key];
    }
  }
}

test(
  'TiDB integration (P10-R4 P10-R5 P2-R19 P2-R26 P2-K2): runs when STUDIO_TIDB_TEST_URL is set',
  { timeout: 60_000 },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) {
        throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      }
      t.skip('Set STUDIO_TIDB_TEST_URL to run TiDB integration tests against a throwaway container');
      return;
    }

    const db = createDb({ url: tidbUrl });
    try {
      const schemaSource = readPrismaSchemaForTiDbIntegration();
      await assertTiDbSchemaAndMemberRoundTrip(db, schemaSource);
      await assertPrismaMigrateDeployIsIdempotent(db, tidbUrl);
      await assertHealthOkOnMigratedDb(db, tidbUrl);
    } finally {
      await db.$disconnect();
    }
  },
);

/**
 * S5 P5: the release head lock and the publish locking reads, as SQL on real TiDB. The only write is the
 * idempotent ReleaseHead insert; every other read targets a missing or an empty set, so no release row is made.
 */
test(
  'TiDB integration (S5 P5): release head lock and publish locking reads run on TiDB without writing release rows',
  { timeout: 60_000 },
  async (t) => {
    if (!tidbUrl) {
      if (ciEnabled) {
        throw new Error('STUDIO_TIDB_TEST_URL is required in CI');
      }
      t.skip('Set STUDIO_TIDB_TEST_URL to run TiDB integration tests against a throwaway container');
      return;
    }

    const db = createDb({ url: tidbUrl });
    try {
      await db.$transaction(async (tx) => {
        const head = await tx.lockReleaseHead();
        assert.ok(Number.isInteger(head.seq) && head.seq >= 0, 'head seq is a non-negative integer');
        assert.equal(await tx.lockReleaseById('s5-p5-no-such-release'), null);
        assert.equal(await tx.lockReleaseByIdempotencyKey('s5-p5-no-such-key'), null);
        assert.deepEqual(await tx.lockReleaseItems('s5-p5-no-such-release', 0), []);
        assert.ok(Array.isArray(await tx.lockAllProjects()));
        assert.ok(Array.isArray(await tx.lockLatestChannels()));
        assert.ok(Array.isArray(await tx.lockAllDrafts()));
      });
    } finally {
      await db.$disconnect();
    }
  },
);