import { z } from 'zod';

import { localizedTextRequiredSchema, localizedTextSchema, slotNameSchema } from './shared';

export const pageHeaderPropsSchema = z.strictObject({
  eyebrow: localizedTextSchema,
  title: localizedTextRequiredSchema,
  intro: localizedTextSchema,
});

export const prosePropsSchema = z.strictObject({
  markdown: localizedTextSchema,
});

export const ctaBandPropsSchema = z.strictObject({
  title: localizedTextRequiredSchema,
  intro: localizedTextSchema,
  showEmail: z.boolean(),
  showSocial: z.boolean(),
});

export const slotPropsSchema = z.strictObject({
  name: slotNameSchema,
  required: z.boolean(),
  providesH1: z.boolean(),
  minHeight: z.enum(['none', 'sm', 'md', 'lg']),
  sample: localizedTextSchema.optional(),
});

export const genericBlockPropSchemas = {
  'page-header': pageHeaderPropsSchema,
  prose: prosePropsSchema,
  'cta-band': ctaBandPropsSchema,
  slot: slotPropsSchema,
} as const;