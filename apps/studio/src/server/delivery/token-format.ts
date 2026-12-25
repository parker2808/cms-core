import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

// S6 P3 (design section 3): read-token format, prefix and hash. Pure: no database, no clock, no environment.
// The token is shown once by the create route (P5). Only the prefix (lookup) and the sha256 of the whole token
// are stored; there is no pepper, because 256 bits of CSPRNG entropy make a pepper unnecessary.

export const DELIVERY_TOKEN_PREFIX = 'cmsd_';
export const DELIVERY_TOKEN_BODY_LENGTH = 43;
export const DELIVERY_TOKEN_LENGTH = DELIVERY_TOKEN_PREFIX.length + DELIVERY_TOKEN_BODY_LENGTH;
export const DELIVERY_TOKEN_PREFIX_LENGTH = 12;
export const DELIVERY_TOKEN_RANDOM_BYTES = 32;

const BASE62_ALPHABET =
  Array.from({ length: 10 }, (_, digit) => String(digit)).join('') +
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const TOKEN_RE = /^cmsd_[0-9A-Za-z]{43}$/;
// The header is the only source of a token. A query string, cookie or body is never read.
const BEARER_RE = /^Bearer (cmsd_[0-9A-Za-z]{43})$/;
const HASH_HEX_RE = /^[0-9a-f]{64}$/;

export type DeliveryRandomSource = (size: number) => Buffer;

export class DeliveryTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeliveryTokenError';
  }
}

/** Base62 of an unsigned 256-bit integer, left-padded to 43 characters. 62^43 exceeds 2^256, so no value is longer. */
function base62Body(bytes: Buffer): string {
  let value = BigInt(`0x${bytes.toString('hex')}`);
  let out = '';
  while (value > 0n) {
    out = BASE62_ALPHABET[Number(value % 62n)] + out;
    value /= 62n;
  }
  return out.padStart(DELIVERY_TOKEN_BODY_LENGTH, '0');
}

/** Token from exactly 32 bytes. Used by generation, and directly by tests with fixed bytes. */
export function formatDeliveryToken(bytes: Buffer): string {
  if (!Buffer.isBuffer(bytes) || bytes.length !== DELIVERY_TOKEN_RANDOM_BYTES) {
    throw new DeliveryTokenError('token entropy must be 32 bytes');
  }
  return DELIVERY_TOKEN_PREFIX + base62Body(bytes);
}

export function generateDeliveryToken(random: DeliveryRandomSource = randomBytes): string {
  return formatDeliveryToken(random(DELIVERY_TOKEN_RANDOM_BYTES));
}

export function isDeliveryToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_RE.test(value);
}

/** The token from an `Authorization` header value, or null for anything else (including a missing header). */
export function parseBearerToken(headerValue: unknown): string | null {
  if (typeof headerValue !== 'string') return null;
  const match = BEARER_RE.exec(headerValue);
  return match?.[1] ?? null;
}

/** The stored lookup prefix: the first 12 characters of a well-formed token. */
export function deliveryTokenPrefix(token: string): string {
  if (!isDeliveryToken(token)) throw new DeliveryTokenError('malformed delivery token');
  return token.slice(0, DELIVERY_TOKEN_PREFIX_LENGTH);
}

/** Lowercase hex sha256 of the whole token, as stored in `DeliveryToken.hash`. */
export function hashDeliveryToken(token: string): string {
  if (!isDeliveryToken(token)) throw new DeliveryTokenError('malformed delivery token');
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * True when the token hashes to the stored value. Both sides are compared as 32-byte buffers with
 * timingSafeEqual. A stored value that is not 64 lowercase hex characters never matches.
 */
export function deliveryTokenMatchesHash(token: string, storedHash: string): boolean {
  if (!isDeliveryToken(token) || typeof storedHash !== 'string' || !HASH_HEX_RE.test(storedHash)) {
    return false;
  }
  const computed = createHash('sha256').update(token, 'utf8').digest();
  return timingSafeEqual(computed, Buffer.from(storedHash, 'hex'));
}
