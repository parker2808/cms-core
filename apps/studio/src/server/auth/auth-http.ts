import { Auth } from '@auth/core';
import type { LoggerInstance } from '@auth/core/types';
import type { NextRequest } from 'next/server';

import type { AuthDb } from './auth-db.ts';
import type { StudioAuthEnv } from './auth-env.ts';
import { buildStudioAuthConfig } from './studio-auth-config.ts';

export type StudioAuthHttpDeps = {
  env: StudioAuthEnv;
  db: AuthDb;
  now?: () => Date;
  request?: NextRequest;
  logger?: LoggerInstance;
};

/** Offline Auth.js HTTP handler for tests and diagnostics (database strategy). */
export function invokeStudioAuthHttp(
  request: Request,
  deps: StudioAuthHttpDeps,
): Promise<Response> {
  const now = deps.now ?? (() => new Date());
  const config = buildStudioAuthConfig(deps.env, deps.db, deps.request, now, {
    logger: deps.logger,
  });
  return Auth(request, config);
}