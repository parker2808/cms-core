import { validateRevalidatePageKey, validateRevalidateVersion } from './config.js';

export type RevalidatePayload = {
  key: string;
  version: number;
  timestamp: number;
  deliveryId: string;
};

export function buildRevalidateBody(payload: RevalidatePayload): string {
  validateRevalidatePageKey(payload.key);
  validateRevalidateVersion(payload.version);
  if (!Number.isInteger(payload.timestamp) || payload.timestamp <= 0) {
    throw new Error('Invalid revalidate timestamp');
  }
  if (!payload.deliveryId || payload.deliveryId.length > 36) {
    throw new Error('Invalid revalidate delivery id');
  }
  return JSON.stringify({
    key: payload.key,
    version: payload.version,
    timestamp: payload.timestamp,
    deliveryId: payload.deliveryId,
  });
}