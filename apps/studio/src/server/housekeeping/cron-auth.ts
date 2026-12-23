import { createHash, timingSafeEqual } from 'node:crypto';

const CRON_SECRET_MIN_LENGTH = 16;

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Checks `Authorization: Bearer <CRON_SECRET>` for the housekeeping cron route (P2-R64).
 * Fails closed when the trimmed secret is unset, blank or shorter than 16 characters.
 * Both sides are hashed first, so timingSafeEqual always gets equal lengths.
 */
export function isCronAuthorized(
  header: string | null,
  getEnv: (name: string) => string | undefined = (name) => process.env[name],
): boolean {
  if (!header) return false;
  const secret = getEnv('CRON_SECRET')?.trim() ?? '';
  if (secret.length < CRON_SECRET_MIN_LENGTH) return false;
  return timingSafeEqual(sha256(header), sha256(`Bearer ${secret}`));
}
