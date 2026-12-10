import './studio-session-types.ts';

import { cache } from 'react';

import { auth } from './auth-runtime.ts';

export type StudioRequestSession = NonNullable<Awaited<ReturnType<typeof getStudioSession>>>;

/**
 * Session and member for the current request (P2-R23), memoized with React cache().
 * Disabled or expired members are treated as unauthenticated.
 */
export const getStudioSession = cache(async () => {
  const session = await auth();
  const user = session?.user;
  if (!user?.memberId) return null;
  if (user.role !== 'owner' && user.role !== 'member') return null;
  return session;
});