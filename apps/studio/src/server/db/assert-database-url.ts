import { assertExactDatabaseUrl } from './studio-db-target.ts';

/**
 * Validates a MySQL connection URL without logging or echoing the value (P2-R19, secrets-hygiene).
 * The URL is checked exactly as given and returned unchanged: a padded or non-ASCII value is rejected, not trimmed.
 */
export function assertDatabaseUrl(url: unknown): string {
  if (typeof url !== 'string' || url.trim() === '') {
    throw new Error('A database URL is required to create the Studio database client');
  }
  assertExactDatabaseUrl(url);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('The database URL is not valid');
  }
  if (parsed.protocol !== 'mysql:') {
    throw new Error('The database URL must use the mysql protocol');
  }
  if (!parsed.hostname) {
    throw new Error('The database URL must include a host');
  }
  if (!parsed.pathname || parsed.pathname === '/') {
    throw new Error('The database URL must include a database name');
  }
  return url;
}