import { readStudioDbInternal } from '../src/server/db/studio-db-internal.ts';
import type { StudioDb } from '../src/server/db/studio-db-types.ts';

/** Test-only: TiDB integration probes need the wrapped full Prisma client. */
export function readFullPrismaClientForIntegrationTests(studio: StudioDb) {
  return readStudioDbInternal(studio).client;
}