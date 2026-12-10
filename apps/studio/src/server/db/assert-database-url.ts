/**
 * Validates a MySQL connection URL without logging or echoing the value (P2-R19, secrets-hygiene).
 */
export function assertDatabaseUrl(url: unknown): string {
  if (typeof url !== 'string' || url.trim() === '') {
    throw new Error('A database URL is required to create the Studio database client');
  }
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('The database URL is not valid');
  }
  if (parsed.protocol !== 'mysql:' && parsed.protocol !== 'mysql2:') {
    throw new Error('The database URL must use the mysql protocol');
  }
  if (!parsed.hostname) {
    throw new Error('The database URL must include a host');
  }
  if (!parsed.pathname || parsed.pathname === '/') {
    throw new Error('The database URL must include a database name');
  }
  return trimmed;
}