import { createHmac, timingSafeEqual } from 'node:crypto';

const MIN_PEPPER_BYTES = 32;

export type AuditIpPepperConfig = {
  currentKeyVer: number;
  peppers: Map<number, Buffer>;
};

/** Load versioned peppers from env names AUDIT_IP_PEPPER_<n> and AUDIT_IP_PEPPER_CURRENT. */
export function loadAuditIpPepperConfig(
  env: NodeJS.ProcessEnv = process.env,
): AuditIpPepperConfig {
  const currentRaw = env.AUDIT_IP_PEPPER_CURRENT?.trim();
  if (!currentRaw || !/^\d+$/.test(currentRaw)) {
    throw new Error('AUDIT_IP_PEPPER_CURRENT must be a positive integer version name');
  }
  const currentKeyVer = Number(currentRaw);
  if (!Number.isInteger(currentKeyVer) || currentKeyVer < 1) {
    throw new Error('AUDIT_IP_PEPPER_CURRENT must be a positive integer version name');
  }

  const peppers = new Map<number, Buffer>();
  for (const [key, value] of Object.entries(env)) {
    const match = /^AUDIT_IP_PEPPER_(\d+)$/.exec(key);
    if (!match || value == null) continue;
    const ver = Number(match[1]);
    const buf = Buffer.from(value, 'utf8');
    if (buf.length < MIN_PEPPER_BYTES) {
      throw new Error(
        `AUDIT_IP_PEPPER_${ver} must be at least ${MIN_PEPPER_BYTES} bytes`,
      );
    }
    peppers.set(ver, buf);
  }

  const current = peppers.get(currentKeyVer);
  if (!current) {
    throw new Error(`AUDIT_IP_PEPPER_${currentKeyVer} is missing or too short`);
  }

  return { currentKeyVer, peppers };
}

export function hmacIpNormalized(
  normalizedIp: string,
  config: AuditIpPepperConfig,
  keyVer: number = config.currentKeyVer,
): { ipHmac: string; keyVer: number } {
  const pepper = config.peppers.get(keyVer);
  if (!pepper) {
    throw new Error(`AUDIT_IP_PEPPER_${keyVer} is not configured`);
  }
  const ipHmac = createHmac('sha256', pepper).update(normalizedIp, 'utf8').digest('hex');
  return { ipHmac, keyVer };
}

/** Constant-time compare for rate-limit keys (hex strings). */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}