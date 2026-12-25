import { randomUUID } from 'node:crypto';

import {
  type AuditIpPepperConfig,
  hmacIpNormalized,
  loadAuditIpPepperConfig,
} from '../audit/audit-pepper.ts';
import { appendAuditLog } from '../audit/audit-repository.ts';
import { getClientIp } from '../audit/client-ip.ts';
import { normalizeIpForAudit } from '../audit/ip-normalize.ts';
import { getDeliveryDb, getRateLimitServiceDb } from '../db/index.ts';
import { getSharedStudioDb } from '../db/studio-db-singleton.ts';
import type { StudioDb } from '../db/studio-db-types.ts';
import { recordReleaseIntegrityFailure } from '../releases/integrity.ts';
import { writeStructuredLog } from '../structured-log.ts';
import { scheduleReadTriggeredDrain } from './drain.ts';
import { createDeliveryService } from './handler.ts';

// S6 P6: production wiring for the delivery route. The route file passes Next's after() in. Pepper and database
// configuration are read on first use, so a missing setting answers 503 for that request and never fails at import.

export const DELIVERY_FAILURE_KEY_PREFIX = 'delivery.fail:';

let pepperConfig: AuditIpPepperConfig | null = null;

/** HMAC key for the failure limiter, or null when the IP cannot be normalized or no pepper is configured. */
export function failureKeyFor(ip: string): string | null {
  const normalized = normalizeIpForAudit(ip);
  if (normalized === null) return null;
  try {
    pepperConfig ??= loadAuditIpPepperConfig(process.env);
    return hmacIpNormalized(`${DELIVERY_FAILURE_KEY_PREFIX}${normalized}`, pepperConfig).ipHmac;
  } catch {
    // Without a pepper the IP limit is skipped for this request; the cause is logged as a code only.
    writeStructuredLog({ level: 'warn', event: 'delivery.ip_limit', code: 'pepper_unavailable' });
    return null;
  }
}

function studioFromEnv(): StudioDb {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error('DATABASE_URL is unset');
  return getSharedStudioDb(url);
}

/** `schedule` is Next's after() from the route file, passed in so this module never imports next (tests run without it). */
export type AfterResponse = (task: () => Promise<void>) => void;

let service: ReturnType<typeof createDeliveryService> | undefined;

export function getDeliveryService(
  schedule: AfterResponse,
): ReturnType<typeof createDeliveryService> {
  service ??= createDeliveryService({
    db: () => getDeliveryDb(studioFromEnv()),
    limiterDb: () => getRateLimitServiceDb(studioFromEnv()),
    now: () => new Date(),
    requestId: () => randomUUID(),
    clientIp: (request) => getClientIp(request),
    failureKey: failureKeyFor,
    log: (input) => writeStructuredLog(input),
    background: schedule,
    // S6 P9: an authenticated read may drain the Outbox, once per 60 s per instance. A missing database setting only
    // skips the drain; the read itself is unaffected.
    drainOnRead: (nowMs) => {
      try {
        void scheduleReadTriggeredDrain(studioFromEnv(), schedule, nowMs);
      } catch {
        // No database handle: nothing to drain for this request.
      }
    },
    recordRevokedUse: async (info) => {
      await appendAuditLog(studioFromEnv(), {
        action: 'delivery.token.revoked_use',
        outcome: 'denied',
        requestId: info.requestId,
        projectId: info.projectId,
        targetType: 'delivery_token',
        targetId: info.tokenId,
        meta: { operation: 'revoked_use', projectId: info.projectId },
        clientIp: info.clientIp,
        at: info.at,
      });
    },
    recordIntegrity: async (info) => {
      await recordReleaseIntegrityFailure(
        { db: studioFromEnv(), actorId: null, requestId: info.requestId, clientIp: info.clientIp, at: info.at },
        info.seq,
      );
    },
  });
  return service;
}
