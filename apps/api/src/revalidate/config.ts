const pageKeyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type RevalidateSenderConfig = {
  targetUrl: URL;
  secret: Buffer;
};

function loopbackHttpAllowed(environment: NodeJS.ProcessEnv, hostname: string): boolean {
  return environment.NODE_ENV === 'test' &&
    (hostname === 'localhost' || hostname === '127.0.0.1');
}

export function readRevalidateSenderConfig(environment: NodeJS.ProcessEnv = process.env):
  RevalidateSenderConfig | null {
  const secretRaw = environment.REVALIDATE_WEBHOOK_SECRET;
  const urlRaw = environment.CMS_REVALIDATE_URL;
  if (!secretRaw || !urlRaw) return null;
  if (!secretRaw.trim()) throw new Error('Revalidate webhook secret must be non-empty');
  let targetUrl: URL;
  try {
    targetUrl = new URL(urlRaw);
  } catch {
    throw new Error('CMS_REVALIDATE_URL must be an absolute URL');
  }
  if (targetUrl.protocol !== 'https:' &&
      !(targetUrl.protocol === 'http:' && loopbackHttpAllowed(environment, targetUrl.hostname))) {
    throw new Error('CMS_REVALIDATE_URL must use HTTPS outside loopback tests');
  }
  if (targetUrl.search || targetUrl.hash) {
    throw new Error('CMS_REVALIDATE_URL must not include query or fragment');
  }
  return { targetUrl, secret: Buffer.from(secretRaw, 'utf8') };
}

export function validateRevalidatePageKey(key: string): void {
  if (!pageKeyPattern.test(key) || key.length > 64) {
    throw new Error('Invalid revalidate page key');
  }
}

export function validateRevalidateVersion(version: number): void {
  if (!Number.isInteger(version) || version <= 0) {
    throw new Error('Invalid revalidate version');
  }
}