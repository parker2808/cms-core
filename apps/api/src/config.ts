import { targetDatabaseUrl } from './database-identity.js';

export function apiConfig(environment: NodeJS.ProcessEnv = process.env) {
  const databaseUrl = targetDatabaseUrl(environment);
  const adminOrigin = environment.CMS_ADMIN_ORIGIN;
  if (!adminOrigin || new URL(adminOrigin).origin !== adminOrigin ||
      !['https:', 'http:'].includes(new URL(adminOrigin).protocol)) {
    throw new Error('A single explicit admin origin is required');
  }
  if (new URL(adminOrigin).protocol !== 'https:' &&
      !['localhost', '127.0.0.1'].includes(new URL(adminOrigin).hostname)) {
    throw new Error('The admin origin must use HTTPS');
  }
  const mediaOrigins = (environment.CMS_MEDIA_ORIGINS ?? '')
    .split(',').filter(Boolean).map((origin) => {
      const parsed = new URL(origin);
      if (parsed.origin !== origin || parsed.protocol !== 'https:') {
        throw new Error('Media origins must be exact HTTPS origins');
      }
      return origin;
    });
  const revalidateUrl = environment.CMS_REVALIDATE_URL;
  if (revalidateUrl) {
    let parsed: URL;
    try {
      parsed = new URL(revalidateUrl);
    } catch {
      throw new Error('CMS_REVALIDATE_URL must be an absolute URL');
    }
    if (parsed.search || parsed.hash) {
      throw new Error('CMS_REVALIDATE_URL must not include query or fragment');
    }
    const loopbackTest = environment.NODE_ENV === 'test' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopbackTest)) {
      throw new Error('CMS_REVALIDATE_URL must use HTTPS outside loopback tests');
    }
  }
  return { databaseUrl, adminOrigin, mediaOrigins };
}
