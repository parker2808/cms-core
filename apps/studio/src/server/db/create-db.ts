import { PrismaMariaDb } from '@prisma/adapter-mariadb';

import { PrismaClient } from '../../generated/prisma/client.ts';
import { assertDatabaseUrl } from './assert-database-url.ts';
import { resolveStudioDbTarget, type StudioDbTarget } from './studio-db-target.ts';
import type { StudioDb } from './studio-db-types.ts';
import { wrapPrismaClientAsStudioDb } from './wrap-studio-db.ts';

export type StudioDbConfig = {
  url: string;
};

type PrismaClientOptions = NonNullable<ConstructorParameters<typeof PrismaClient>[0]>;

export type CreateDbDeps = {
  createAdapter?: (target: StudioDbTarget) => NonNullable<PrismaClientOptions['adapter']>;
};

/**
 * Builds a narrowed Studio DB handle. Does not connect until the first query.
 * A non-local host must use the verified TLS target (sslaccept=strict), or this throws before any adapter exists.
 * Only this module and wrap helpers construct the full Prisma client.
 */
export function createDb(config: StudioDbConfig, deps: CreateDbDeps = {}): StudioDb {
  const url = assertDatabaseUrl(config.url);
  const target = resolveStudioDbTarget(url);
  const createAdapter =
    deps.createAdapter ?? ((connectionTarget: StudioDbTarget) => new PrismaMariaDb(connectionTarget));
  const client = new PrismaClient({ adapter: createAdapter(target) });
  return wrapPrismaClientAsStudioDb(client);
}