import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'x-cms-signature';

export function signRevalidateBody(secret: Buffer, bodyUtf8: string): string {
  const digest = createHmac('sha256', secret).update(bodyUtf8, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

export function verifyRevalidateSignature(secret: Buffer, bodyUtf8: string, header: string): boolean {
  const expected = signRevalidateBody(secret, bodyUtf8);
  const left = Buffer.from(expected, 'utf8');
  const right = Buffer.from(header, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}