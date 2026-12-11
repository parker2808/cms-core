import type { NextRequest } from 'next/server';

import { getSharedStudioDb } from '../../../../../src/server/db/studio-db-singleton.ts';
import {
  buildCsrfIssueResponse,
  readCsrfRouteDeps,
} from '../../../../../src/server/http/csrf-issue-response.ts';

/** Bootstrap: GET returns token without rotating when the csrf cookie matches the session hash. */
export async function GET(request: NextRequest) {
  const base = readCsrfRouteDeps();
  const db = getSharedStudioDb(base.databaseUrl);
  return buildCsrfIssueResponse(request, {
    db,
    now: new Date(),
    studioOrigin: base.studioOrigin,
    mode: 'bootstrap',
  });
}

/** Desync refresh after 403 CSRF_INVALID (section 7 table, ADR-14). */
export async function POST(request: NextRequest) {
  const base = readCsrfRouteDeps();
  const db = getSharedStudioDb(base.databaseUrl);
  return buildCsrfIssueResponse(request, {
    db,
    now: new Date(),
    studioOrigin: base.studioOrigin,
    mode: 'refresh',
  });
}