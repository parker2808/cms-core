import { getSharedStudioDb } from '../../../../src/server/db/studio-db-singleton.ts';
import { isCronAuthorized } from '../../../../src/server/housekeeping/cron-auth.ts';
import {
  buildHousekeepingTasks,
  type HousekeepingTasks,
  runHousekeeping,
} from '../../../../src/server/housekeeping/run-housekeeping.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** Builds the four maintenance tasks, or null when DATABASE_URL is missing or invalid. Runs only after auth passes. */
function tryBuildTasks(): HousekeepingTasks | null {
  try {
    return buildHousekeepingTasks(getSharedStudioDb(process.env.DATABASE_URL ?? ''), new Date());
  } catch {
    return null;
  }
}

/**
 * Daily housekeeping for Vercel Cron (P2-R64). Bearer CRON_SECRET only: no session, cookie or query string.
 * Next maps HEAD to this GET, so HEAD also runs the deletes. A hung query blocks later tasks (open gap P2-R45).
 */
export async function GET(request: Request) {
  if (!isCronAuthorized(request.headers.get('authorization'))) {
    return Response.json({ error: { code: 'UNAUTHORIZED' } }, { status: 401, headers: NO_STORE });
  }
  const tasks = tryBuildTasks();
  if (!tasks) return Response.json({ ok: false }, { status: 500, headers: NO_STORE });
  const result = await runHousekeeping(tasks);
  return Response.json(result, { status: result.ok ? 200 : 500, headers: NO_STORE });
}
