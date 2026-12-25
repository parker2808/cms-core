import type { DeliveryReadDb, DeliveryTokenRow, RateLimitServiceDb } from '../db/studio-db-types.ts';
import { isRateLimited, recordRateLimitFailure } from '../ratelimit/rate-limit-bucket.ts';
import { SHARED_SCOPE } from '../tokens/read-tokens.ts';
import { createTokenAuthenticator } from './authenticate.ts';
import { buildDeliveryEnvelope, DeliveryIntegrityError, deliveryScopes } from './envelope.ts';
import { deliveryEtag, ifNoneMatchHits } from './etag.ts';
import { servedImageHosts } from './image-hosts.ts';
import {
  createOncePerInterval,
  createTokenWindowLimiter,
  INTEGRITY_RECORD_INTERVAL_MS,
  RETRY_AFTER_SECONDS,
  REVOKED_USE_AUDIT_INTERVAL_MS,
  TOKEN_TOUCH_INTERVAL_MS,
} from './limits.ts';

// S6 P6 (design section 4; Revision 1 R1.1): GET /api/delivery/v1/{project}/{channel}. Own handler, never defineRoute,
// no cookies, no CORS. The order is fixed: parse, token (lookup and full compare), IP limit for failures only, per-token
// limit, project and channel with identical 404s, pointer, checksum row, image hosts (P6b), ETag, then the verified
// envelope.

export type DeliveryParams = { project: string; channel: string };

export type DeliveryServiceDeps = {
  /** Lazy read handle. Throws when the database is not configured, which answers 503. */
  db: () => DeliveryReadDb;
  /** The IP failure limiter reads and writes RateLimitBucket through this handle. */
  limiterDb: () => RateLimitServiceDb;
  now: () => Date;
  requestId: () => string;
  /** A single trusted client IP, or null (local runs, or an untrusted list-shaped header). */
  clientIp: (request: Request) => string | null;
  /** HMAC key for the failure limiter over `delivery.fail:<ip>`; null skips the IP limit (for example, no pepper). */
  failureKey: (ip: string) => string | null;
  /** Runs after the response (Next after()). Tasks must not throw; the handler catches its own errors. */
  background: (task: () => Promise<void>) => void;
  /**
   * S6 P9: called for each authenticated request (never for a malformed or rejected one). Production schedules an
   * Outbox drain through the shared read gate, at most once per 60 s per instance. Tests leave it unset.
   */
  drainOnRead?: (nowMs: number) => void;
  recordRevokedUse: (info: DeliveryAuditInfo & { tokenId: string; projectId: string }) => Promise<void>;
  recordIntegrity: (info: DeliveryAuditInfo & { seq: number; releaseId: string }) => Promise<void>;
  /** Code-only log line for the 503 catch-all. No message, stack, token or URL is ever passed. */
  log?: (input: { level: 'error'; event: string; requestId: string; code: string }) => void;
};

const SAFE_CODE_RE = /^[A-Z0-9_]{1,40}$/;

/** A short, fixed-shape code from a thrown value, or `unexpected`. Messages and stacks are never read. */
export function loggableCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === 'string' && SAFE_CODE_RE.test(code)) return code;
  }
  return 'unexpected';
}

export type DeliveryAuditInfo = { clientIp: string | null; requestId: string; at: Date };

const MESSAGES = {
  UNAUTHORIZED: 'Missing or invalid delivery token.',
  NOT_FOUND: 'Not found.',
  NO_RELEASE: 'This channel has no release yet.',
  RATE_LIMITED: 'Too many requests. Retry later.',
  INTEGRITY: 'Release data failed verification.',
  UNAVAILABLE: 'Delivery is temporarily unavailable.',
} as const;

type ErrorCode = keyof typeof MESSAGES;

const STATUS: Record<ErrorCode, number> = {
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  NO_RELEASE: 404,
  RATE_LIMITED: 429,
  INTEGRITY: 500,
  UNAVAILABLE: 503,
};

const SEMVER_RE = /^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const PACKAGE_MAX_LENGTH = 20;
const CACHE_PRIVATE = 'private, no-cache';
const JSON_TYPE = 'application/json; charset=utf-8';

function errorResponse(code: ErrorCode, requestId: string, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { code, message: MESSAGES[code] }, requestId }), {
    status: STATUS[code],
    headers: { 'Content-Type': JSON_TYPE, 'Cache-Control': 'no-store', ...extra },
  });
}

/** X-CMS-Package is stored only when it is a semver shape of at most 20 characters (design section 3). */
export function parsePackageHeader(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > PACKAGE_MAX_LENGTH) return null;
  return SEMVER_RE.test(trimmed) ? trimmed : null;
}

export function createDeliveryService(deps: DeliveryServiceDeps) {
  const authenticator = createTokenAuthenticator();
  const tokenLimiter = createTokenWindowLimiter();
  const revokedUseOnce = createOncePerInterval(REVOKED_USE_AUDIT_INTERVAL_MS);
  const integrityOnce = createOncePerInterval(INTEGRITY_RECORD_INTERVAL_MS);

  function audit(task: () => Promise<void>): void {
    deps.background(async () => {
      try {
        await task();
      } catch {
        // Only the failure is kept; the audit writer already logs codes, never values.
      }
    });
  }

  function scheduleRevokedUse(row: DeliveryTokenRow, ip: string | null, requestId: string, at: Date): void {
    if (!revokedUseOnce.take(row.id, at.getTime())) return;
    audit(() =>
      deps.recordRevokedUse({ tokenId: row.id, projectId: row.projectId, clientIp: ip, requestId, at }),
    );
  }

  function scheduleIntegrity(releaseId: string, seq: number, ip: string | null, requestId: string, at: Date): void {
    if (!integrityOnce.take(releaseId, at.getTime())) return;
    audit(() => deps.recordIntegrity({ releaseId, seq, clientIp: ip, requestId, at }));
  }

  /** Counts one failing request against the IP. True when the IP is already over the limit (the request then gets 429). */
  async function failureIsLimited(ip: string | null, at: Date): Promise<boolean> {
    if (ip === null) return false;
    const key = deps.failureKey(ip);
    if (key === null) return false;
    const limiter = deps.limiterDb();
    if (await isRateLimited(limiter, key, at)) return true;
    await recordRateLimitFailure(limiter, key, at);
    return false;
  }

  function scheduleTouch(
    db: DeliveryReadDb,
    token: { id: string; prefix: string; lastUsedAt: Date | null },
    packageVersion: string | null,
    at: Date,
  ): void {
    const due = token.lastUsedAt === null || at.getTime() - token.lastUsedAt.getTime() >= TOKEN_TOUCH_INTERVAL_MS;
    if (!due) return;
    const staleBefore = new Date(at.getTime() - TOKEN_TOUCH_INTERVAL_MS);
    deps.background(async () => {
      try {
        await db.touchToken(token.id, staleBefore, at, packageVersion);
        authenticator.noteTouched(token.prefix, at);
      } catch {
        // A missed touch only delays lastUsedAt; the request has already been answered.
      }
    });
  }

  async function integrityFailure(
    db: DeliveryReadDb,
    releaseId: string,
    knownSeq: number | null,
    ip: string | null,
    requestId: string,
    at: Date,
  ): Promise<Response> {
    const seq = knownSeq ?? (await db.findRelease(releaseId))?.seq ?? 0;
    scheduleIntegrity(releaseId, seq, ip, requestId, at);
    return errorResponse('INTEGRITY', requestId);
  }

  /** A stored image host list that fails the served rule: 500, nothing served, no 304 either. Only a code is logged. */
  function invalidImageHosts(requestId: string): Response {
    try {
      deps.log?.({ level: 'error', event: 'delivery.image_hosts', requestId, code: 'IMAGE_HOSTS' });
    } catch {
      // A logging failure must not change the answer.
    }
    return errorResponse('INTEGRITY', requestId);
  }

  async function respond(request: Request, params: DeliveryParams, requestId: string): Promise<Response> {
    const at = deps.now();
    const nowMs = at.getTime();
    const ip = deps.clientIp(request);
    const db = deps.db();

    const auth = await authenticator.authenticate(request.headers.get('authorization'), db, nowMs);
    if (auth.kind === 'malformed') return errorResponse('UNAUTHORIZED', requestId);
    if (auth.kind === 'rejected') {
      if (auth.revoked !== null) scheduleRevokedUse(auth.revoked, ip, requestId, at);
      if (await failureIsLimited(ip, at)) {
        return errorResponse('RATE_LIMITED', requestId, { 'Retry-After': String(RETRY_AFTER_SECONDS) });
      }
      return errorResponse('UNAUTHORIZED', requestId);
    }

    const token = auth.token;
    if (!tokenLimiter.consume(token.id, nowMs)) {
      return errorResponse('RATE_LIMITED', requestId, { 'Retry-After': String(RETRY_AFTER_SECONDS) });
    }
    scheduleTouch(db, token, parsePackageHeader(request.headers.get('x-cms-package')), at);
    deps.drainOnRead?.(nowMs);

    // Project and channel: identical 404 for every mismatch. The stored key is compared exactly (the collation may be
    // case-insensitive), and the token's project is the only project read.
    const project = await db.findProjectById(token.projectId);
    if (project === null || project.key !== params.project) return errorResponse('NOT_FOUND', requestId);
    if (token.channelName !== null && token.channelName !== params.channel) return errorResponse('NOT_FOUND', requestId);
    const channel = await db.findChannel(token.projectId, params.channel);
    if (channel === null || channel.name !== params.channel) return errorResponse('NOT_FOUND', requestId);
    if (channel.releaseId === null) return errorResponse('NO_RELEASE', requestId);
    const releaseId = channel.releaseId;

    // The per-project checksum, else the shared row (a project with no row has none of its own items).
    const ownChecksum = await db.findProjectChecksum(releaseId, project.key);
    const hasProjectRow = ownChecksum !== null;
    const checksum = ownChecksum ?? (await db.findProjectChecksum(releaseId, SHARED_SCOPE));
    if (checksum === null) return integrityFailure(db, releaseId, null, ip, requestId, at);

    // S6 P6b: the stored list is checked again before the ETag (which covers it) and the envelope are built.
    const imageHosts = servedImageHosts(project.imageHosts);
    if (imageHosts === null) return invalidImageHosts(requestId);

    const etag = deliveryEtag({
      project: project.key,
      channel: channel.name,
      checksum,
      channelRevision: channel.revision,
      imageHosts,
    });
    if (ifNoneMatchHits(request.headers.get('if-none-match'), etag)) {
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, 'Cache-Control': CACHE_PRIVATE, Vary: 'Authorization' },
      });
    }

    const release = await db.findRelease(releaseId);
    if (release === null) return integrityFailure(db, releaseId, 0, ip, requestId, at);
    const items = await db.findItems(releaseId, deliveryScopes(project.key));
    const checksums = [...new Set(items.map((item) => item.blobChecksum))];
    const blobs = checksums.length === 0 ? [] : await db.findBlobs(checksums);

    let envelope;
    try {
      envelope = buildDeliveryEnvelope({
        project: project.key,
        channel: channel.name,
        channelRevision: channel.revision,
        release,
        projectKey: project.key,
        hasProjectRow,
        expectedChecksum: checksum,
        imageHosts,
        items,
        blobs,
      });
    } catch (error) {
      if (error instanceof DeliveryIntegrityError) {
        return integrityFailure(db, releaseId, release.seq, ip, requestId, at);
      }
      throw error;
    }

    return new Response(JSON.stringify(envelope), {
      status: 200,
      headers: { 'Content-Type': JSON_TYPE, ETag: etag, 'Cache-Control': CACHE_PRIVATE, Vary: 'Authorization' },
    });
  }

  return {
    async handle(request: Request, params: DeliveryParams): Promise<Response> {
      const requestId = deps.requestId();
      try {
        return await respond(request, params, requestId);
      } catch (error) {
        // Any database or configuration error: 503, with no detail that could leak. The log keeps only a code.
        try {
          deps.log?.({ level: 'error', event: 'delivery.request', requestId, code: loggableCode(error) });
        } catch {
          // A logging failure must not change the answer.
        }
        return errorResponse('UNAVAILABLE', requestId);
      }
    },
  };
}
