import type { NextRequest } from 'next/server';

import { createDb } from '../../../../../src/server/db/index.ts';
import {
  buildCsrfIssueResponse,
  readCsrfRouteDeps,
} from '../../../../../src/server/http/csrf-issue-response.ts';

/** Bootstrap: GET issues CSRF without a CSRF gate (P2-R45 state-free GET for issuance). */
export async function GET(request: NextRequest) {
  const base = readCsrfRouteDeps();
  const db = createDb({ url: base.databaseUrl });
  return buildCsrfIssueResponse(request, {
    db,
    now: base.now,
    studioOrigin: base.studioOrigin,
    requireWriteOrigin: false,
  });
}

/** Desync refresh after 403 CSRF_INVALID (section 7 table, ADR-14). Origin and session required. */
export async function POST(request: NextRequest) {
  const base = readCsrfRouteDeps();
  const db = createDb({ url: base.databaseUrl });
  return buildCsrfIssueResponse(request, {
    db,
    now: base.now,
    studioOrigin: base.studioOrigin,
    requireWriteOrigin: true,
  });
}