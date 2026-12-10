import { parseOwnerGithubId, parseOwnerReset } from './sign-in-policy.ts';

/** Auth-related env names only; values read at runtime, never logged (P2-R27). */
export type StudioAuthEnv = {
  authSecret: string;
  githubClientId: string;
  githubClientSecret: string;
  ownerGithubId: string | null;
  ownerReset: boolean;
  studioOrigin: string | null;
  databaseUrl: string;
};

export type ReadAuthEnvOptions = {
  getEnv?: (name: string) => string | undefined;
};

const SENTINEL_MARKERS = [
  'AUTH_SECRET',
  'AUTH_GITHUB_SECRET',
  'STUDIO_AUTH_SENTINEL',
] as const;

/** Redact known secret env values from strings thrown or logged in tests (P2-R27). */
export function redactSentinels(
  message: string,
  env: Partial<Record<(typeof SENTINEL_MARKERS)[number], string>>,
): string {
  let out = message;
  for (const key of SENTINEL_MARKERS) {
    const value = env[key];
    if (value && value.length > 0) {
      out = out.split(value).join(`[redacted:${key}]`);
    }
  }
  return out;
}

export function readStudioAuthEnv(options: ReadAuthEnvOptions = {}): StudioAuthEnv {
  const getEnv = options.getEnv ?? ((name: string) => process.env[name]);
  const authSecret = getEnv('AUTH_SECRET')?.trim() ?? '';
  const githubClientId = getEnv('AUTH_GITHUB_ID')?.trim() ?? '';
  const githubClientSecret = getEnv('AUTH_GITHUB_SECRET')?.trim() ?? '';
  const databaseUrl = getEnv('DATABASE_URL')?.trim() ?? '';
  const studioOrigin = getEnv('STUDIO_ORIGIN')?.trim() ?? null;

  return {
    authSecret,
    githubClientId,
    githubClientSecret,
    ownerGithubId: parseOwnerGithubId(getEnv('STUDIO_OWNER_GITHUB_ID')),
    ownerReset: parseOwnerReset(getEnv('STUDIO_OWNER_RESET')),
    studioOrigin,
    databaseUrl,
  };
}

export function assertAuthRuntimeEnv(env: StudioAuthEnv): void {
  if (!env.authSecret) throw new Error('AUTH_SECRET is not configured');
  if (!env.githubClientId) throw new Error('AUTH_GITHUB_ID is not configured');
  if (!env.githubClientSecret) throw new Error('AUTH_GITHUB_SECRET is not configured');
  if (!env.databaseUrl) throw new Error('DATABASE_URL is not configured');
}

export function sessionCookieName(): string {
  const secure =
    process.env.NODE_ENV === 'production' &&
    (process.env.VERCEL_ENV === 'production' ||
      process.env.STUDIO_ORIGIN?.startsWith('https://') === true);
  return secure ? '__Host-studio.session' : 'studio.session';
}

export function sessionCookieOptions(): {
  httpOnly: true;
  sameSite: 'lax';
  path: '/';
  secure: boolean;
} {
  const name = sessionCookieName();
  const secure = name.startsWith('__Host-');
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure,
  };
}