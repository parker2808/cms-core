import { z } from 'zod';

import type { TokenSchema, TokenSchemaEntry } from './token-schema';

// S4 P2: colour strings are at most 64 characters and use spaces only. oklch(L C H): L is 0..1
// (or 0..100%), C is 0..0.5, H is 0..360. Digits only, so `oklch(. . .)` is refused.
const COLOR_MAX_LENGTH = 64;
const OKLCH_NUMBER = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`;
const oklchPattern = new RegExp(
  `^oklch\\( *(${OKLCH_NUMBER})(%?) +(${OKLCH_NUMBER}) +(${OKLCH_NUMBER}) *\\)$`,
  'i',
);
const hexColor = z.string().max(COLOR_MAX_LENGTH).regex(/^#[0-9a-f]{6}$/i);
const oklchColor = z
  .string()
  .max(COLOR_MAX_LENGTH)
  .regex(oklchPattern)
  .refine((text) => {
    const [, lightness = '', percent, chroma = '', hue = ''] = oklchPattern.exec(text) ?? [];
    const lightnessMax = percent ? 100 : 1;
    return Number(lightness) <= lightnessMax && Number(chroma) <= 0.5 && Number(hue) <= 360;
  });
export const colorValueSchema = z.union([hexColor, oklchColor]);

export const lengthValueSchema = z
  .object({
    value: z.number(),
    unit: z.enum(['px', 'rem']),
  })
  .strict();

export const fontStackValueSchema = z.enum(['system-sans', 'system-serif', 'system-mono']);

export const durationValueSchema = z.number().int();

// S4 P2: shadow bounds, inclusive, in px (rem counts as 16px). Offsets and spread -100..100,
// blur 0..200.
const shadowLength = (min: number, max: number) =>
  lengthValueSchema.refine(({ value, unit }) => {
    const px = unit === 'rem' ? value * 16 : value;
    return px >= min && px <= max;
  });

export const shadowValueSchema = z
  .object({
    offsetX: shadowLength(-100, 100),
    offsetY: shadowLength(-100, 100),
    blur: shadowLength(0, 200),
    spread: shadowLength(-100, 100),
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