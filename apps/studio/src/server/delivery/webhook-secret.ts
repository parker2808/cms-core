import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import type { DeliveryRandomSource } from './token-format.ts';

// S6 P3 (design section 5, R1.2): the webhook signing secret and its encryption at rest. Pure: keys are read from
// an environment object at call time (never at import), so a missing key fails only the call that needs it.
// Secret: `cmsw_` + 32 random bytes as base64url. Stored: AES-256-GCM, random 12-byte IV, AAD = projectId,
// encoded base64url(iv | tag | ciphertext). Writes use `WEBHOOK_KEY_CURRENT`; reads use the row's key version.

export const WEBHOOK_SECRET_PREFIX = 'cmsw_';
export const WEBHOOK_SECRET_RANDOM_BYTES = 32;
export const WEBHOOK_SECRET_LENGTH = WEBHOOK_SECRET_PREFIX.length + 43;

const SECRET_RE = /^cmsw_[0-9A-Za-z_-]{43}$/;
const KEY_HEX_RE = /^[0-9a-fA-F]{64}$/;
const KEY_VERSION_RE = /^[1-9][0-9]{0,8}$/;
const CIPHER_RE = /^[0-9A-Za-z_-]+$/;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type WebhookKeyEnv = Readonly<Record<string, string | undefined>>;

export type WebhookSecretErrorCode =
  | 'key_missing'
  | 'key_invalid'
  | 'input_invalid'
  | 'cipher_invalid'
  | 'decrypt_failed';

// Messages are fixed text. They name environment variables at most, never a value, key, secret or cipher.
const MESSAGES: Record<WebhookSecretErrorCode, string> = {
  key_missing: 'webhook encryption key is not configured',
  key_invalid: 'webhook encryption key is malformed',
  input_invalid: 'webhook secret input is invalid',
  cipher_invalid: 'stored webhook secret is malformed',
  decrypt_failed: 'stored webhook secret could not be decrypted',
};

export class WebhookSecretError extends Error {
  readonly code: WebhookSecretErrorCode;

  constructor(code: WebhookSecretErrorCode) {
    super(MESSAGES[code]);
    this.name = 'WebhookSecretError';
    this.code = code;
  }
}

export function isWebhookSecret(value: unknown): value is string {
  return typeof value === 'string' && SECRET_RE.test(value);
}

export function generateWebhookSecret(random: DeliveryRandomSource = randomBytes): string {
  const bytes = random(WEBHOOK_SECRET_RANDOM_BYTES);
  if (!Buffer.isBuffer(bytes) || bytes.length !== WEBHOOK_SECRET_RANDOM_BYTES) {
    throw new WebhookSecretError('input_invalid');
  }
  return WEBHOOK_SECRET_PREFIX + bytes.toString('base64url');
}

function parseKeyVersion(raw: string): number {
  if (!KEY_VERSION_RE.test(raw)) throw new WebhookSecretError('key_invalid');
  return Number(raw);
}

/** Key `WEBHOOK_KEY_<n>`: 64 hex characters, surrounding whitespace ignored. Missing and malformed are different codes. */
function loadKey(keyVer: number, env: WebhookKeyEnv): Buffer {
  const raw = env[`WEBHOOK_KEY_${keyVer}`]?.trim();
  if (raw === undefined || raw === '') throw new WebhookSecretError('key_missing');
  if (!KEY_HEX_RE.test(raw)) throw new WebhookSecretError('key_invalid');
  return Buffer.from(raw, 'hex');
}

/** The write key: `WEBHOOK_KEY_CURRENT` names the version, and `WEBHOOK_KEY_<n>` holds it. */
export function currentWebhookKey(env: WebhookKeyEnv = process.env): { keyVer: number; key: Buffer } {
  const raw = env.WEBHOOK_KEY_CURRENT?.trim();
  if (raw === undefined || raw === '') throw new WebhookSecretError('key_missing');
  const keyVer = parseKeyVersion(raw);
  return { keyVer, key: loadKey(keyVer, env) };
}

function requireProjectId(projectId: string): Buffer {
  if (typeof projectId !== 'string' || projectId.length === 0) {
    throw new WebhookSecretError('input_invalid');
  }
  return Buffer.from(projectId, 'utf8');
}

export function encryptWebhookSecret(
  secret: string,
  projectId: string,
  env: WebhookKeyEnv = process.env,
): { cipher: string; keyVer: number } {
  if (!isWebhookSecret(secret)) throw new WebhookSecretError('input_invalid');
  const aad = requireProjectId(projectId);
  const { keyVer, key } = currentWebhookKey(env);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { cipher: Buffer.concat([iv, tag, body]).toString('base64url'), keyVer };
}

/** Decrypts a stored secret. A wrong project, a wrong key, or any changed byte gives `decrypt_failed`. */
export function decryptWebhookSecret(
  cipherText: string,
  projectId: string,
  keyVer: number,
  env: WebhookKeyEnv = process.env,
): string {
  if (!Number.isInteger(keyVer) || keyVer < 1) throw new WebhookSecretError('input_invalid');
  const aad = requireProjectId(projectId);
  if (typeof cipherText !== 'string' || !CIPHER_RE.test(cipherText)) {
    throw new WebhookSecretError('cipher_invalid');
  }
  const blob = Buffer.from(cipherText, 'base64url');
  if (blob.length <= IV_BYTES + TAG_BYTES) throw new WebhookSecretError('cipher_invalid');
  const key = loadKey(keyVer, env);
  const iv = blob.subarray(0, IV_BYTES);
  const tag = blob.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const data = blob.subarray(IV_BYTES + TAG_BYTES);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    if (!isWebhookSecret(plain)) throw new WebhookSecretError('decrypt_failed');
    return plain;
  } catch {
    throw new WebhookSecretError('decrypt_failed');
  }
}
