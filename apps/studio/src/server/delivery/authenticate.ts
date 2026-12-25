import type { DeliveryReadDb, DeliveryTokenRow } from '../db/studio-db-types.ts';
import {
  createBoundedMap,
  DELIVERY_CACHE_MAX_ENTRIES,
  NEGATIVE_CACHE_TTL_MS,
  TOKEN_CACHE_TTL_MS,
} from './limits.ts';
import {
  deliveryTokenMatchesHash,
  deliveryTokenPrefix,
  isDeliveryToken,
  parseBearerToken,
} from './token-format.ts';

// S6 P6 (design section 4; Revision 1 R1.1 items 1, 2 and 4). Token first: the lookup and the full sha256 compare
// run on every request, cached or not. Only a failing request is counted against an IP, and that is the handler's
// job, so this module reports the outcome and never decides the IP limit.

export type AuthorizedToken = {
  id: string;
  projectId: string;
  channelName: string | null;
  lastUsedAt: Date | null;
  prefix: string;
};

export type AuthOutcome =
  /** No well-formed bearer token. Never reads the database and is never counted. */
  | { kind: 'malformed' }
  /** Unknown prefix, wrong secret, or revoked. `revoked` is set only when the database row is revoked. */
  | { kind: 'rejected'; revoked: DeliveryTokenRow | null }
  | { kind: 'ok'; token: AuthorizedToken };

type CachedRow = { row: DeliveryTokenRow; expiresAt: number };

export type TokenAuthenticator = {
  authenticate: (authorization: unknown, db: DeliveryReadDb, nowMs: number) => Promise<AuthOutcome>;
  /** Keeps the cached snapshot's lastUsedAt current after a touch, so the same instance does not repeat it. */
  noteTouched: (prefix: string, at: Date) => void;
};

export function createTokenAuthenticator(): TokenAuthenticator {
  // Found tokens only, and only when not revoked. A cached row is never trusted on its own: the hash is compared on
  // every request. Unknown prefixes are remembered briefly (negative cache).
  const positive = createBoundedMap<CachedRow>(DELIVERY_CACHE_MAX_ENTRIES);
  const negative = createBoundedMap<number>(DELIVERY_CACHE_MAX_ENTRIES);

  async function lookup(prefix: string, db: DeliveryReadDb, nowMs: number): Promise<DeliveryTokenRow | null> {
    const cached = positive.get(prefix);
    if (cached && cached.expiresAt > nowMs) return cached.row;
    if (cached) positive.delete(prefix);
    const unknownUntil = negative.get(prefix);
    if (unknownUntil !== undefined && unknownUntil > nowMs) return null;
    if (unknownUntil !== undefined) negative.delete(prefix);

    const row = await db.findTokenByPrefix(prefix);
    if (row === null) {
      negative.set(prefix, nowMs + NEGATIVE_CACHE_TTL_MS);
      return null;
    }
    if (row.revokedAt === null) positive.set(prefix, { row, expiresAt: nowMs + TOKEN_CACHE_TTL_MS });
    return row;
  }

  return {
    async authenticate(authorization, db, nowMs) {
      const token = parseBearerToken(authorization);
      if (token === null || !isDeliveryToken(token)) return { kind: 'malformed' };
      const prefix = deliveryTokenPrefix(token);
      const row = await lookup(prefix, db, nowMs);
      if (row === null) return { kind: 'rejected', revoked: null };
      // Every request, cached or not: the presented token's sha256 against the stored hash, constant time.
      const matches = deliveryTokenMatchesHash(token, row.hash);
      if (!matches) return { kind: 'rejected', revoked: null };
      if (row.revokedAt !== null) return { kind: 'rejected', revoked: row };
      return {
        kind: 'ok',
        token: {
          id: row.id,
          projectId: row.projectId,
          channelName: row.channelName,
          lastUsedAt: row.lastUsedAt,
          prefix,
        },
      };
    },
    noteTouched(prefix, at) {
      const cached = positive.get(prefix);
      if (cached) positive.set(prefix, { ...cached, row: { ...cached.row, lastUsedAt: at } });
    },
  };
}
