import { createDb } from './create-db.ts';
import type { StudioDb } from './studio-db-types.ts';

let sharedStudioDb: StudioDb | undefined;
let sharedStudioDbUrl: string | undefined;

/** Lazy shared Studio DB handle for request wrappers (P2-R28). No connect at import time. */
export function getSharedStudioDb(databaseUrl: string): StudioDb {
  if (sharedStudioDb && sharedStudioDbUrl === databaseUrl) {
    return sharedStudioDb;
  }
  sharedStudioDb = createDb({ url: databaseUrl });
  sharedStudioDbUrl = databaseUrl;
  return sharedStudioDb;
}

/** Test seam: replace or clear the shared handle between isolated cases. */
export function setSharedStudioDbForTests(db: StudioDb | undefined, url?: string): void {
  sharedStudioDb = db;
  sharedStudioDbUrl = url;
}