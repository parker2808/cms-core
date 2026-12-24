/**
 * Types for scripts/loopback-db-url.mjs. They mirror the implementation: the frozen host list, the
 * refusal error with its `code`, the host returned by loopbackHostOf, and the fixed refusal text.
 * test/loopback-db-url-types.ts checks these declarations against their use.
 */
export declare const LOOPBACK_DB_HOSTS: readonly string[];

/** A refusal. `code` is the only content that may reach output. */
export declare class LoopbackUrlError extends Error {
  code: string;
  constructor(code: string);
}

/**
 * Returns the parsed host of a mysql URL when it is exactly one of LOOPBACK_DB_HOSTS. Throws a
 * LoopbackUrlError otherwise. The caller must connect to the returned host, not re-parse the string.
 */
export declare function loopbackHostOf(url: unknown): string;

/** Fixed one-line refusal text for a code. Never echoes the URL. */
export declare function loopbackRefusalMessage(code: string): string;
