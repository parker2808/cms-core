import type { PrismaClient } from '../../generated/prisma/client.ts';

/** Prisma handle for auth; tests may substitute a fake that matches these surfaces. */
export type AuthDb = Pick<
  PrismaClient,
  | 'user'
  | 'account'
  | 'session'
  | 'member'
  | 'auditLog'
  | 'auditIp'
  | 'rateLimitBucket'
  | '$transaction'
  | '$queryRaw'
  | '$executeRaw'
>;