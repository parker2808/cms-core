import { test } from 'node:test';

import { createDb } from '../src/server/db/index.ts';
import {
  assertPrismaMigrateDeployIsIdempotent,
  assertTiDbSchemaAndMemberRoundTrip,
  readPrismaSchemaForTiDbIntegration,
} from './tidb-integration-probes.ts';

const tidbUrl = process.env.STUDIO_TIDB_TEST_URL?.trim();
const ciEnabled = process.env.CI === 'true' || process.env.CI === '1';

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
    } finally {
      await db.$disconnect();
    }
  },
);