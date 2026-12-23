import { isIP } from 'node:net';
import { rootCertificates } from 'node:tls';

/**
 * Connection target for the mariadb adapter. A loopback URL passes through unchanged (CI and local
 * containers have no TLS). Any other host gets an explicit config: TLS with verified certificates
 * from the publicly trusted roots in Node, checked against the URL host, and no redirects.
 */
export type RemoteStudioDbConfig = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  permitRedirect: false;
  ssl: { rejectUnauthorized: true; ca: string[]; servername: string };
};

export type StudioDbTarget = string | RemoteStudioDbConfig;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1']);
const LOOPBACK_REJECTED_PARAMS = ['host', 'socketPath'] as const;
const DEFAULT_PORT = 3306;
const PRINTABLE_ASCII_ONLY = /^[\x21-\x7e]+$/;

/**
 * Rejects a URL that is not exactly its own trimmed value, or that holds any character outside
 * printable ASCII (0x21-0x7e). The value is never trimmed, so the string that passes here is the
 * string the adapter receives. The message never echoes the URL.
 */
export function assertExactDatabaseUrl(url: string): void {
  if (url !== url.trim() || !PRINTABLE_ASCII_ONLY.test(url)) {
    throw dbTargetError(
      'STUDIO_DB_URL_NOT_EXACT',
      'The database URL must contain only printable ASCII with no leading or trailing spaces',
    );
  }
}

/**
 * Resolves a validated mysql URL to the adapter target. Throws fixed-code errors whose messages
 * never include the URL, host, user or password. Other URL parameters are dropped for a non-local
 * host, because the explicit config replaces them.
 */
export function resolveStudioDbTarget(url: string): StudioDbTarget {
  assertExactDatabaseUrl(url);
  const parsed = new URL(url);
  const host = stripIpv6Brackets(parsed.hostname);
  if (LOOPBACK_HOSTS.has(host)) {
    for (const name of LOOPBACK_REJECTED_PARAMS) {
      if (parsed.searchParams.has(name)) {
        throw dbTargetError(
          'STUDIO_DB_LOOPBACK_PARAM_REJECTED',
          'The database URL must not set host or socketPath parameters',
        );
      }
    }
    return url;
  }
  if (isIP(host) !== 0) {
    throw dbTargetError(
      'STUDIO_DB_HOST_NOT_DNS',
      'A non-local database host must be a DNS name for certificate verification',
    );
  }
  const sslModes = parsed.searchParams.getAll('sslaccept');
  if (sslModes.length !== 1 || sslModes[0] !== 'strict') {
    throw dbTargetError(
      'STUDIO_DB_TLS_REQUIRED',
      'A database URL for a non-local host requires sslaccept=strict',
    );
  }
  return {
    host,
    port: parsed.port === '' ? DEFAULT_PORT : Number(parsed.port),
    user: decodeUrlPart(parsed.username),
    password: decodeUrlPart(parsed.password),
    database: decodeUrlPart(parsed.pathname.slice(1)),
    permitRedirect: false,
    ssl: { rejectUnauthorized: true, ca: [...rootCertificates], servername: host },
  };
}

function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

function decodeUrlPart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw dbTargetError('STUDIO_DB_URL_INVALID', 'The database URL is not valid');
  }
}

function dbTargetError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}
