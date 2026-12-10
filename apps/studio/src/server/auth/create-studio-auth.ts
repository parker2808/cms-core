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

  return NextAuth((request: NextRequest | undefined) => {
    const env = deps.env ?? readStudioAuthEnv();
    assertAuthRuntimeEnv(env);
    const db =
      deps.db ??
      createDb({
        url: env.databaseUrl,
      });
    return buildStudioAuthConfig(env, db, request, now);
  });
}