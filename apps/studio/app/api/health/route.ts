import { getHealthProbeDb } from '../../../src/server/db/index.ts';
import { getSharedStudioDb } from '../../../src/server/db/studio-db-singleton.ts';
import { EXPECTED_MIGRATION_NAMES } from '../../../src/server/health/expected-migrations.ts';
import { checkHealth } from '../../../src/server/health/health-check.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * P10-R21 GET /api/health: public and read-only. No login, no cookie or input read, and bodies
 * hold only fixed literals. Env reads and db construction run inside checkHealth's guarded probe,
 * so a missing or invalid DATABASE_URL yields the 503 body.
 */
export async function GET() {
  const result = await checkHealth({
    probe: () => getHealthProbeDb(getSharedStudioDb(requiredDatabaseUrl())),
    expected: EXPECTED_MIGRATION_NAMES,
    sha: process.env.VERCEL_GIT_COMMIT_SHA,
  });
  return Response.json(result.body, {
    status: result.status,
    headers: { 'cache-control': 'no-store' },
  });
}

function requiredDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url === undefined || url === '') {
    throw new Error('DATABASE_URL is unset');
  }
  return url;
}
