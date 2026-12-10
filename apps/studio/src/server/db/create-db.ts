import { PrismaMariaDb } from '@prisma/adapter-mariadb';

import { PrismaClient } from '../../generated/prisma/client.ts';
import { assertDatabaseUrl } from './assert-database-url.ts';
import type { StudioDb } from './studio-db-types.ts';
import { wrapPrismaClientAsStudioDb } from './wrap-studio-db.ts';

export type StudioDbConfig = {
  url: string;
};

type PrismaClientOptions = NonNullable<ConstructorParameters<typeof PrismaClient>[0]>;

export type CreateDbDeps = {
  createAdapter?: (url: string) => NonNullable<PrismaClientOptions['adapter']>;
};

/**
 * Builds a narrowed Studio DB handle. Does not connect until the first query.
 * Only this module and wrap helpers construct the full Prisma client.
 */
export function createDb(config: StudioDbConfig, deps: CreateDbDeps = {}): StudioDb {
  const url = assertDatabaseUrl(config.url);
  const createAdapter =
    deps.createAdapter ?? ((connectionUrl: string) => new PrismaMariaDb(connectionUrl));
  const client = new PrismaClient({ adapter: createAdapter(url) });
  return wrapPrismaClientAsStudioDb(client);
}