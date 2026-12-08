/** Server runtime only: uses node:crypto. */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type WebhookHeaderSource =
  | Record<string, string | string[] | undefined>
  | { get(name: string): string | null };

export type WebhookRequest = {
  headers: WebhookHeaderSource;
  rawBody: string;
};

export type VerifyWebhookOptions = {
  /** During secret rotation the previous secret may still verify (P9-E9). */
  previousSecret?: string;
  /** Replay window in seconds (default 300, P9-R23). */
  maxDriftSec?: number;
};

const SIGNATURE_HEADER = 'x-cms-signature';

function headerValue(headers: WebhookRequest['headers'], name: string): string | undefined {
  if (typeof (headers as { get?: unknown }).get === 'function') {
    return (headers as { get(name: string): string | null }).get(name) ?? undefined;
  }
  const record = headers as Record<string, string | string[] | undefined>;
  const direct = record[name] ?? record[name.toLowerCase()];
  if (Array.isArray(direct)) return direct[0];
  return direct;
}

function parseSignatureHeader(value: string | undefined): { t: number; v1: string } | null {
  if (!value) return null;
  const parts = value.split(',').map((part) => part.trim());
  let timestamp: number | undefined;
  let signature: string | undefined;
  for (const part of parts) {
    const [key, raw] = part.split('=');
    if (!raw) continue;
    if (key === 't') timestamp = Number.parseInt(raw, 10);
    if (key === 'v1') signature = raw.trim();
  }
  if (timestamp === undefined || !Number.isFinite(timestamp) || !signature) return null;
  if (!/^[0-9a-f]+$/i.test(signature)) return null;
  return { t: timestamp, v1: signature.toLowerCase() };
}

function signaturesMatch(expectedHex: string, providedHex: string): boolean {
  if (expectedHex.length !== providedHex.length) return false;
  try {
    const expected = Buffer.from(expectedHex, 'hex');
    const provided = Buffer.from(providedHex, 'hex');
    if (expected.length !== provided.length) return false;
    return timingSafeEqual(expected, provided);
  } catch {
    return false;
  }
}

function computeSignature(secret: string, timestamp: number, rawBody: string): string {
  const payload = `${timestamp}.${rawBody}`;
  return createHmac('sha256', secret).update(payload).digest('hex');
}

function verifyWithSecret(
  secret: string,
  timestamp: number,
  rawBody: string,
  provided: string,
): boolean {
  const expected = computeSignature(secret, timestamp, rawBody);
  return signaturesMatch(expected, provided);
}

export function verifyWebhook(
  req: WebhookRequest,
  secret: string,
  nowSec: number,
  options: VerifyWebhookOptions = {},
): boolean {
  if (typeof secret !== 'string' || secret.length === 0) {
    return false;
  }
  const maxDrift = options.maxDriftSec ?? 300;
  if (!Number.isFinite(nowSec) || !Number.isFinite(maxDrift) || maxDrift < 0) {
    return false;
  }
  const parsed = parseSignatureHeader(headerValue(req.headers, SIGNATURE_HEADER));
  if (!parsed) return false;
  if (!(Math.abs(nowSec - parsed.t) <= maxDrift)) return false;
  if (verifyWithSecret(secret, parsed.t, req.rawBody, parsed.v1)) return true;
  const previous = options.previousSecret;
  if (previous !== undefined) {
    if (typeof previous !== 'string' || previous.length === 0) {
      return false;
    }
    return verifyWithSecret(previous, parsed.t, req.rawBody, parsed.v1);
  }
  return false;
}