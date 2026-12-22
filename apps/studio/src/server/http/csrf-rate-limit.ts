import { createHmac } from 'node:crypto';

import { readStudioAuthEnv } from '../auth/auth-env.ts';
import type { StudioDb } from '../db/index.ts';
import { getRateLimitServiceDb } from '../db/index.ts';
import {
  consumeRateLimitSlot,
  isRateLimited,
  recordRateLimitFailure,
} from '../ratelimit/rate-limit-bucket.ts';

const CSRF_REJECT_PREFIX = 'csrf.reject:';

/** HMAC key for csrf.reject audit rate limit (member id, never raw IP, P2-R58). */
export function csrfRejectRateLimitKey(memberId: string): string {
  const env = readStudioAuthEnv();
  const secret = env.authSecret;
  if (!secret) {
    throw new Error('AUTH_SECRET is not configured');
  }
  return createHmac('sha256', secret)
    .update(`${CSRF_REJECT_PREFIX}${memberId}`)
    .digest('hex');
}

/** HMAC key for the csrf rotation budget (H2a); prefix differs from csrf.reject. */
export function csrfRefreshRateLimitKey(memberId: string): string {
  const secret = readStudioAuthEnv().authSecret;
  if (!secret) {
    throw new Error('AUTH_SECRET is not configured');
  }
  return createHmac('sha256', secret).update(`csrf.refresh:${memberId}`).digest('hex');
}

/** Spend one csrf rotation slot (H2a); false when over the limit. Throws on error (fail closed). */
export async function consumeCsrfRefreshSlot(db: StudioDb, memberId: string, now: Date): Promise<boolean> {
  return consumeRateLimitSlot(getRateLimitServiceDb(db), csrfRefreshRateLimitKey(memberId), now);
}

/** True when a csrf.reject audit row should be written (rate-limited after threshold, section 7). */
export async function shouldAppendCsrfRejectAudit(
  db: StudioDb,
  memberId: string,
  now: Date,
): Promise<boolean> {
  const key = csrfRejectRateLimitKey(memberId);
  const rateDb = getRateLimitServiceDb(db);
  if (await isRateLimited(rateDb, key, now)) {
    return false;
  }
  await recordRateLimitFailure(rateDb, key, now);
  return true;
}