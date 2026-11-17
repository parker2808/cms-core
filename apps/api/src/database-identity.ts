export function targetDatabaseUrl(environment: NodeJS.ProcessEnv = process.env): string {
  const raw = environment.CMS_DATABASE_URL;
  const expected = environment.CMS_DATABASE_NAME;
  if (!raw || !expected || !/^cms_[a-z0-9_]+$/.test(expected)) {
    throw new Error('An explicit cms_ target database identity is required');
  }
  const parsed = new URL(raw);
  if (!['mysql:', 'mysqls:'].includes(parsed.protocol) ||
      decodeURIComponent(parsed.pathname.slice(1)) !== expected ||
      !parsed.hostname) {
    throw new Error('CMS target database identity mismatch');
  }
  return raw;
}
