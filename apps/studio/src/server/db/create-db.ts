import { PrismaMariaDb } from '@prisma/adapter-mariadb';

import { PrismaClient } from '../../generated/prisma/client.ts';
import { assertDatabaseUrl } from './assert-database-url.ts';

export type StudioDbConfig = {
  url: string;
};

type PrismaClientOptions = NonNullable<ConstructorParameters<typeof PrismaClient>[0]>;

export type CreateDbDeps = {
  createAdapter?: (url: string) => NonNullable<PrismaClientOptions['adapter']>;
};

/**
 * Builds a Prisma client for Studio. Does not connect until the first query.
 * The MariaDB driver adapter is constructed here so production can swap adapters in S2h.
 */
export function createDb(config: StudioDbConfig, deps: CreateDbDeps = {}): PrismaClient {
  const url = assertDatabaseUrl(config.url);
  const createAdapter =
    deps.createAdapter ?? ((connectionUrl: string) => new PrismaMariaDb(connectionUrl));
  return new PrismaClient({ adapter: createAdapter(url) });
}