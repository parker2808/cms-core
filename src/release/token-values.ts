import { z } from 'zod';

import type { TokenSchema, TokenSchemaEntry } from './token-schema';

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);
const oklchColor = z.string().regex(/^oklch\(\s*[0-9.]+%?\s+[0-9.]+\s+[0-9.]+\s*\)$/i);
export const colorValueSchema = z.union([hexColor, oklchColor]);

export const lengthValueSchema = z
  .object({
    value: z.number(),
    unit: z.enum(['px', 'rem']),
  })
  .strict();

export const fontStackValueSchema = z.enum(['system-sans', 'system-serif', 'system-mono']);

export const durationValueSchema = z.number().int();

export const shadowValueSchema = z
  .object({
    offsetX: lengthValueSchema,
    offsetY: lengthValueSchema,
    blur: lengthValueSchema,
    spread: lengthValueSchema,
    color: colorValueSchema,
  })
  .strict();

export type ColorValue = z.infer<typeof colorValueSchema>;
export type LengthValue = z.infer<typeof lengthValueSchema>;
export type FontStackValue = z.infer<typeof fontStackValueSchema>;
export type DurationValue = z.infer<typeof durationValueSchema>;
export type ShadowValue = z.infer<typeof shadowValueSchema>;
export type TokenValue =
  | ColorValue
  | LengthValue
  | FontStackValue
  | DurationValue
  | ShadowValue;

const tokenModeSchema = z
  .object({
    light: z.union([
      colorValueSchema,
      lengthValueSchema,
      fontStackValueSchema,
      durationValueSchema,
      shadowValueSchema,
    ]),
    dark: z
      .union([
        colorValueSchema,
        lengthValueSchema,
        fontStackValueSchema,
        durationValueSchema,
        shadowValueSchema,
      ])
      .optional(),
  })
  .strict();

export function tokenNameSchema(schema: TokenSchema) {
  return z.enum(Object.keys(schema) as [string, ...string[]]);
}

export function tokenSetDocSchema(schema: TokenSchema) {
  return z
    .object({
      schemaVersion: z.literal(1),
      values: z
        .record(z.string(), tokenModeSchema)
        .superRefine((values, context) => {
          for (const key of Object.keys(values)) {
            if (!(key in schema)) {
              context.addIssue({ code: 'custom', message: `unknown token name: ${key}` });
            }
          }
        }),
    })
    .strict();
}

export type TokenSetDoc = z.infer<ReturnType<typeof tokenSetDocSchema>>;

export function validatorForEntry(entry: TokenSchemaEntry): z.ZodType<TokenValue> {
  switch (entry.type) {
    case 'color':
      return colorValueSchema;
    case 'length':
      return lengthValueSchema.superRefine((value, context) => {
        if (entry.min !== undefined && value.value < entry.min) {
          context.addIssue({ code: 'custom', message: 'below min' });
        }
        if (entry.max !== undefined && value.value > entry.max) {
          context.addIssue({ code: 'custom', message: 'above max' });
        }
      });
    case 'fontStack':
      return fontStackValueSchema;
    case 'duration':
      return durationValueSchema.superRefine((value, context) => {
        if (entry.min !== undefined && value < entry.min) {
          context.addIssue({ code: 'custom', message: 'below min' });
        }
        if (entry.max !== undefined && value > entry.max) {
          context.addIssue({ code: 'custom', message: 'above max' });
        }
      });
    case 'shadow':
      return shadowValueSchema;
  }
}