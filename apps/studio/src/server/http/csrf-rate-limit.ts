import { createHmac } from 'node:crypto';

import { readStudioAuthEnv } from '../auth/auth-env.ts';
import type { StudioDb } from '../db/index.ts';
import { getRateLimitServiceDb } from '../db/index.ts';
import {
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