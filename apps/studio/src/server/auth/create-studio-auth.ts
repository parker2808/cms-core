import type { NextRequest } from 'next/server';
import NextAuth from 'next-auth';

import { createDb } from '../db/index.ts';
import type { AuthDb } from './auth-db.ts';
import {
  assertAuthRuntimeEnv,
  readStudioAuthEnv,
  type StudioAuthEnv,
} from './auth-env.ts';
import { buildStudioAuthConfig } from './studio-auth-config.ts';

export type CreateStudioAuthDeps = {
  env?: StudioAuthEnv;
  db?: AuthDb;
  now?: () => Date;
};

export { buildStudioAuthConfig } from './studio-auth-config.ts';

export function createStudioAuth(deps: CreateStudioAuthDeps = {}) {
  const now = deps.now ?? (() => new Date());
  let memoizedDb: AuthDb | undefined = deps.db;

  return NextAuth((request: NextRequest | undefined) => {
    const env = deps.env ?? readStudioAuthEnv();
    assertAuthRuntimeEnv(env);
    if (!memoizedDb) {
      memoizedDb = createDb({
        url: env.databaseUrl,
      });
    }
    const db = deps.db ?? memoizedDb;
    return buildStudioAuthConfig(env, db, request, now);
  });
}