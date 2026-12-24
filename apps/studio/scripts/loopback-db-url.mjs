/**
 * Loopback-only guard for the throwaway TiDB scripts. These scripts are plain .mjs run by bare
 * `node` in CI, so they cannot import the TypeScript resolver in src/server/db/studio-db-target.ts.
 * The loopback rule here mirrors that resolver: the same exact host set, no case folding, and the
 * same printable-ASCII rule. A parity test pins the two together.
 *
 * Error messages are fixed codes. They never include the URL, host, user or password.
 */
export const LOOPBACK_DB_HOSTS = Object.freeze(['localhost', '127.0.0.1', '::1']);

const PRINTABLE_ASCII_ONLY = /^[\x21-\x7e]+$/;

/** A refusal. `code` is the only content that may reach output. */
export class LoopbackUrlError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
LoopbackUrlError.prototype.name = 'LoopbackUrlError';

/**
 * Returns the parsed host of a mysql URL when it is exactly one of LOOPBACK_DB_HOSTS. Throws a
 * LoopbackUrlError otherwise. The caller must connect to the returned host, not re-parse the string.
 */
export function loopbackHostOf(url) {
  if (typeof url !== 'string' || url === '' || url !== url.trim() || !PRINTABLE_ASCII_ONLY.test(url)) {
    throw new LoopbackUrlError('DB_URL_NOT_EXACT');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new LoopbackUrlError('DB_URL_INVALID');
  }
  if (parsed.protocol !== 'mysql:') throw new LoopbackUrlError('DB_URL_PROTOCOL');
  const host = parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname;
  if (!LOOPBACK_DB_HOSTS.includes(host)) throw new LoopbackUrlError('DB_HOST_NOT_LOOPBACK');
  return host;
}

/** Fixed one-line refusal text for a code. Never echoes the URL. */
export function loopbackRefusalMessage(code) {
  return `REFUSED: ${code}. DATABASE_URL must be a mysql URL whose host is exactly localhost, 127.0.0.1 or [::1]; this script connects to loopback only.`;
}
