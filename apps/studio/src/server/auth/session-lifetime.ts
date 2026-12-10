export const SESSION_SLIDING_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;

export type SessionTimestamps = {
  createdAt: Date;
  lastSeenAt: Date;
  expires: Date;
};

export function isSessionExpired(
  now: Date,
  row: SessionTimestamps,
): boolean {
  if (row.expires.getTime() <= now.getTime()) return true;
  if (row.createdAt.getTime() + SESSION_ABSOLUTE_MS <= now.getTime()) return true;
  return false;
}

export function nextSessionExpiry(createdAt: Date, now: Date): Date {
  const slidingEnd = now.getTime() + SESSION_SLIDING_MS;
  const absoluteEnd = createdAt.getTime() + SESSION_ABSOLUTE_MS;
  return new Date(Math.min(slidingEnd, absoluteEnd));
}

export function shouldRefreshSessionLastSeen(lastSeenAt: Date, now: Date): boolean {
  return now.getTime() - lastSeenAt.getTime() >= SESSION_REFRESH_INTERVAL_MS;
}