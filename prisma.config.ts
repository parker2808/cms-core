import { defineConfig } from 'prisma/config';

const placeholderUrl =
  process.env.DATABASE_URL ?? 'mysql://placeholder.invalid/studio_synthetic';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: placeholderUrl },
});