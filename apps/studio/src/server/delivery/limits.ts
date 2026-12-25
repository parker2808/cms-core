// S6 P6 (design sections 4 and 7; Revision 1 R1.1): in-memory limits and caches for the delivery route. Per instance and
// best effort. Pure: the caller passes the clock. Nothing here writes to the database.

export const TOKEN_CACHE_TTL_MS = 60_000;
export const NEGATIVE_CACHE_TTL_MS = 30_000;
export const DELIVERY_CACHE_MAX_ENTRIES = 1000;
/** A successful request refreshes lastUsedAt at most this often (design section 3). */
export const TOKEN_TOUCH_INTERVAL_MS = 5 * 60_000;
export const TOKEN_REQUESTS_PER_WINDOW = 60;
export const TOKEN_WINDOW_MS = 60_000;
export const TOKEN_LIMITER_MAX_KEYS = 10_000;
export const RETRY_AFTER_SECONDS = 30;
export const REVOKED_USE_AUDIT_INTERVAL_MS = 60 * 60_000;
export const INTEGRITY_RECORD_INTERVAL_MS = 60 * 60_000;

/** Insertion-ordered map with a size cap: the oldest entry is evicted first. */
export type BoundedMap<V> = {
  get: (key: string) => V | undefined;
  set: (key: string, value: V) => void;
  delete: (key: string) => void;
  size: () => number;
};

export function createBoundedMap<V>(maxEntries: number): BoundedMap<V> {
  const entries = new Map<string, V>();
  return {
    get: (key) => entries.get(key),
    set(key, value) {
      entries.delete(key);
      entries.set(key, value);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    delete: (key) => {
      entries.delete(key);
    },
    size: () => entries.size,
  };
}

type WindowCount = { windowStartMs: number; count: number };

/**
 * Fixed window per token id: at most TOKEN_REQUESTS_PER_WINDOW authenticated requests per window. The caller runs it
 * only after a token has matched, so a wrong secret never spends a project's budget (Revision 1, P1-1 item 4).
 */
export function createTokenWindowLimiter(): { consume: (tokenId: string, nowMs: number) => boolean } {
  const windows = createBoundedMap<WindowCount>(TOKEN_LIMITER_MAX_KEYS);
  return {
    consume(tokenId, nowMs) {
      const windowStartMs = Math.floor(nowMs / TOKEN_WINDOW_MS) * TOKEN_WINDOW_MS;
      const current = windows.get(tokenId);
      const next: WindowCount =
        current && current.windowStartMs === windowStartMs
          ? { windowStartMs, count: current.count + 1 }
          : { windowStartMs, count: 1 };
      windows.set(tokenId, next);
      return next.count <= TOKEN_REQUESTS_PER_WINDOW;
    },
  };
}

/** Allows one action per key per interval (revoked-use audit, integrity record). Returns false inside the interval. */
export function createOncePerInterval(intervalMs: number): { take: (key: string, nowMs: number) => boolean } {
  const last = createBoundedMap<number>(DELIVERY_CACHE_MAX_ENTRIES);
  return {
    take(key, nowMs) {
      const previous = last.get(key);
      if (previous !== undefined && nowMs - previous < intervalMs) return false;
      last.set(key, nowMs);
      return true;
    },
  };
}
