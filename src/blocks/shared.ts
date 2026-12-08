import { z } from 'zod';

export const localizedTextSchema = z.strictObject({
  en: z.string().max(5000),
  vi: z.string().max(5000),
});

export const localizedTextRequiredSchema = z.strictObject({
  en: z.string().min(1).max(500),
  vi: z.string().min(1).max(500),
});

export const FORBIDDEN_SLOT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const slotNameSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,31}$/, 'P7-R4 slot name')
  .refine((name) => !FORBIDDEN_SLOT_KEYS.has(name), 'P7-R4 forbidden slot name');

export function isForbiddenMapKey(key: string): boolean {
  return FORBIDDEN_SLOT_KEYS.has(key);
}

export function assertSafeSlotsMap(
  slots: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; code: 'INVALID_SLOTS_MAP' } {
  if (slots === undefined) return { ok: true, value: Object.create(null) };
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) {
    return { ok: false, code: 'INVALID_SLOTS_MAP' };
  }
  const record = slots as Record<string, unknown>;
  if (Object.getPrototypeOf(record) !== Object.prototype && Object.getPrototypeOf(record) !== null) {
    return { ok: false, code: 'INVALID_SLOTS_MAP' };
  }
  const safe = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (isForbiddenMapKey(key)) return { ok: false, code: 'INVALID_SLOTS_MAP' };
    safe[key] = record[key];
  }
  return { ok: true, value: safe };
}