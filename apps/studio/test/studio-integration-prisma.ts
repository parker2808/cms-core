import type { StudioDb } from '../src/server/db/index.ts';
import {
  type IntegrationPrismaClient,
  readFullPrismaClientForIntegrationTests,
} from './studio-integration-db-access.ts';

/** TiDB/integration cleanup paths only (not StudioDb surface). */
export function integrationPrisma(studio: StudioDb): IntegrationPrismaClient {
  return readFullPrismaClientForIntegrationTests(studio);
}