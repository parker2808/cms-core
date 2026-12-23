import type { HealthProbeDb, StudioDb } from './studio-db-types.ts';
import { readPrismaClientInStudioDbModule } from './wrap-studio-db.ts';

/**
 * Read-only probe for GET /api/health. Both queries are fixed tagged literals with no
 * values; the lint block for this file bans every other raw-SQL form.
 */
export function getHealthProbeDb(studio: StudioDb): HealthProbeDb {
  const client = readPrismaClientInStudioDbModule(studio);
  return {
    async ping() {
      await client.$queryRaw`SELECT 1`;
    },
    async appliedMigrationNames() {
      const rows = await client.$queryRaw<Array<{ migration_name: string }>>`
        SELECT migration_name FROM _prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
      return rows.map((row) => row.migration_name);
    },
  };
}
