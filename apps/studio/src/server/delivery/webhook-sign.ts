import { createHmac } from 'node:crypto';

import { isWebhookSecret, WebhookSecretError } from './webhook-secret.ts';

// S6 P3 (design section 5, Revision 1 R1.2): the `X-CMS-Signature` header for one webhook body. Pure: the caller
// passes the time and the secrets. Exactly one `v1` is sent. While the previous secret is in its overlap window
// (`previousExpiresAt` after now) it signs, so a host that still holds only the old secret verifies; otherwise
// the current secret signs. Clearing `previousSecret` (a rotation with dropPrevious) signs with the current one at once.

export const WEBHOOK_SIGNATURE_HEADER = 'X-CMS-Signature';

export type WebhookSigningSecrets = {
  secret: string;
  previousSecret?: string | null;
  previousExpiresAt?: Date | null;
};

function requireSecret(value: unknown): string {
  if (!isWebhookSecret(value)) throw new WebhookSecretError('input_invalid');
  return value;
}

/** The secret that signs at `nowMs`. Input is checked here too, so a bad row never produces a header. */
export function selectSigningSecret(secrets: WebhookSigningSecrets, nowMs: number): string {
  const current = requireSecret(secrets.secret);
  if (secrets.previousSecret === undefined || secrets.previousSecret === null) return current;
  const previous = requireSecret(secrets.previousSecret);
  const expiresAt = secrets.previousExpiresAt?.getTime();
  if (expiresAt !== undefined && Number.isFinite(expiresAt) && expiresAt > nowMs) return previous;
  return current;
}

/** Header value `t=<sec>,v1=<hex>`, HMAC-SHA256 over `t + "." + body`. The body must be sent byte for byte. */
export function signWebhookBody(
  body: string,
  secrets: WebhookSigningSecrets,
  nowMs: number,
): string {
  if (typeof body !== 'string' || !Number.isFinite(nowMs)) {
    throw new WebhookSecretError('input_invalid');
  }
  const signingSecret = selectSigningSecret(secrets, nowMs);
  const timestamp = Math.floor(nowMs / 1000);
  const v1 = createHmac('sha256', signingSecret).update(`${timestamp}.${body}`, 'utf8').digest('hex');
  return `t=${timestamp},v1=${v1}`;
}
