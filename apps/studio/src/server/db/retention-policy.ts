/** AuditIp retention window and batch cap. Owned by db/; audit/ re-exports them. */
export const AUDIT_IP_RETENTION_DAYS = 90;
export const AUDIT_IP_DELETE_BATCH_MAX = 500;

/** Expired Session rows deleted per sweep (P2-R25). Owned by db/. */
export const SESSION_DELETE_BATCH_MAX = 100;

/** RateLimitBucket fixed window and batch cap. Owned by db/; ratelimit/ re-exports them. */
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const RATE_LIMIT_DELETE_BATCH_MAX = 500;

/** OpsError keeps the newest rows; one trim run deletes at most the batch cap (P10-R28). Owned by db/. */
export const OPS_ERROR_KEEP_NEWEST = 200;
export const OPS_ERROR_DELETE_BATCH_MAX = 500;

export function auditIpCutoff(now: Date): Date {
  return new Date(now.getTime() - AUDIT_IP_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

export function rateLimitCutoff(now: Date): Date {
  return new Date(now.getTime() - RATE_LIMIT_WINDOW_MS);
}
