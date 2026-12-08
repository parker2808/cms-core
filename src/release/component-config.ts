import { z } from 'zod';

import { STUDIO_COMPONENTS } from './studio-components';
import { TOKEN_SCHEMA } from './token-schema';

const tokenNames = new Set(Object.keys(TOKEN_SCHEMA));

const variantKeySchema = z.string().regex(/^[a-z][a-z0-9-]{0,23}$/);

const localizedLabelSchema = z
  .object({
    en: z.string().max(40),
    vi: z.string().max(40),
  })
  .strict();

const variantEntrySchema = z
  .object({
    key: variantKeySchema,
    label: localizedLabelSchema,
    props: z.record(z.string(), z.unknown()),
  })
  .strict();

const sizesSchema = z
  .object({
    sm: z.boolean(),
    md: z.boolean(),
    lg: z.boolean(),
  })
  .strict();

const propsRecordSchema = z.record(z.string(), z.unknown());

const BLOCKED_PROP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function auditPropRecord(input: unknown, label: string): void {
  if (!input || typeof input !== 'object') return;
  for (const key of Object.keys(input as Record<string, unknown>)) {
    if (BLOCKED_PROP_KEYS.has(key)) {
      throw new ComponentConfigError('INVALID', `forbidden prop key: ${key} in ${label}`);
    }
  }
}

function auditComponentConfigInput(input: Record<string, unknown>): void {
  auditPropRecord(input.defaults, 'defaults');
  const variants = input.variants;
  if (Array.isArray(variants)) {
    for (const entry of variants) {
      if (entry && typeof entry === 'object') {
        auditPropRecord((entry as { props?: unknown }).props, 'variant props');
      }
    }
  }
  const sizeProps = input.sizeProps;
  if (sizeProps && typeof sizeProps === 'object') {
    for (const size of ['sm', 'md', 'lg']) {
      auditPropRecord((sizeProps as Record<string, unknown>)[size], `sizeProps.${size}`);
    }
  }
}

function auditOverrideInput(input: Record<string, unknown>): void {
  auditPropRecord(input.defaults, 'override defaults');
  const variants = input.variants;
  if (variants && typeof variants === 'object') {
    for (const [key, props] of Object.entries(variants)) {
      auditPropRecord(props, `override variant ${key}`);
    }
  }
}

export const componentConfigDocSchema = z
  .object({
    schemaVersion: z.literal(1),
    componentType: z.enum(STUDIO_COMPONENTS),
    componentVersion: z.number().int().nonnegative(),
    defaults: propsRecordSchema,
    variants: z
      .array(variantEntrySchema)
      .max(12)
      .superRefine((variants, context) => {
        const seen = new Set<string>();
        for (const [index, entry] of variants.entries()) {
          if (seen.has(entry.key)) {
            context.addIssue({
              code: 'custom',
              message: `duplicate variant key: ${entry.key}`,
              path: [index, 'key'],
            });
          }
          seen.add(entry.key);
        }
      }),
    sizes: sizesSchema,
    sizeProps: z
      .object({
        sm: propsRecordSchema.optional(),
        md: propsRecordSchema.optional(),
        lg: propsRecordSchema.optional(),
      })
      .strict()
      .partial(),
    tokenBindings: z.record(z.string().min(1).max(120), z.string().min(1)).superRefine((bindings, context) => {
      for (const [path, token] of Object.entries(bindings)) {
        if (!tokenNames.has(token)) {
          context.addIssue({
            code: 'custom',
            message: `unknown token name: ${token}`,
            path: [path],
          });
        }
      }
    }),
    enabled: z.boolean(),
  })
  .strict();

export const componentOverrideDocSchema = z
  .object({
    schemaVersion: z.literal(1),
    defaults: propsRecordSchema.optional(),
    variants: z.record(z.string(), propsRecordSchema).optional(),
  })
  .strict();

export type ComponentConfigDoc = z.infer<typeof componentConfigDocSchema>;
export type ComponentOverrideDoc = z.infer<typeof componentOverrideDocSchema>;

export class ComponentConfigError extends Error {
  constructor(
    readonly code: 'INVALID' | 'UNKNOWN_VARIANT' | 'VARIANT_LIMIT',
    message: string,
  ) {
    super(message);
    this.name = 'ComponentConfigError';
  }
}

export const ComponentConfigDoc = componentConfigDocSchema;
export const ComponentOverrideDoc = componentOverrideDocSchema;

export function parseComponentConfigDoc(input: unknown): ComponentConfigDoc {
  if (input && typeof input === 'object') {
    auditComponentConfigInput(input as Record<string, unknown>);
  }
  const parsed = componentConfigDocSchema.safeParse(input);
  if (!parsed.success) {
    throw new ComponentConfigError('INVALID', parsed.error.message);
  }
  return parsed.data;
}

export function parseComponentOverrideDoc(
  shared: ComponentConfigDoc,
  input: unknown,
): ComponentOverrideDoc {
  if (input && typeof input === 'object') {
    auditOverrideInput(input as Record<string, unknown>);
  }
  const parsed = componentOverrideDocSchema.safeParse(input);
  if (!parsed.success) {
    throw new ComponentConfigError('INVALID', parsed.error.message);
  }
  const allowedVariantKeys = new Set(shared.variants.map((variant) => variant.key));
  if (parsed.data.variants) {
    for (const key of Object.keys(parsed.data.variants)) {
      if (!variantKeySchema.safeParse(key).success) {
        throw new ComponentConfigError('INVALID', `invalid override variant key: ${key}`);
      }
      if (!allowedVariantKeys.has(key)) {
        throw new ComponentConfigError('UNKNOWN_VARIANT', `override variant not in shared config: ${key}`);
      }
    }
  }
  return parsed.data;
}