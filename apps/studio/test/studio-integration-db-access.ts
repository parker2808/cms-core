import type { StudioDb } from '../src/server/db/index.ts';
import { readPrismaClientInStudioDbModule } from '../src/server/db/wrap-studio-db.ts';

export type IntegrationPrismaClient = ReturnType<typeof readPrismaClientInStudioDbModule>;

export function readFullPrismaClientForIntegrationTests(studio: StudioDb): IntegrationPrismaClient {
  return readPrismaClientInStudioDbModule(studio);
}