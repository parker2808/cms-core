/** AuditIp retention window and batch cap. Owned by db/; audit/ re-exports them. */
export const AUDIT_IP_RETENTION_DAYS = 90;
export const AUDIT_IP_DELETE_BATCH_MAX = 500;

/** RateLimitBucket fixed window and batch cap. Owned by db/; ratelimit/ re-exports them. */
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const RATE_LIMIT_DELETE_BATCH_MAX = 500;

export function auditIpCutoff(now: Date): Date {
  return new Date(now.getTime() - AUDIT_IP_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

export function rateLimitCutoff(now: Date): Date {
  return new Date(now.getTime() - RATE_LIMIT_WINDOW_MS);
}
