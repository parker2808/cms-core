import { defineConfig } from 'prisma/config';

import { targetDatabaseUrl } from './src/database-identity.js';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: process.env.CMS_DATABASE_URL ? { url: targetDatabaseUrl() } : undefined,
});
