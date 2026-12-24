import { lengthValueSchema, shadowValueSchema } from '@parker2808/cms-core/release';
import { z } from 'zod';

import { parseTokenSaveBody, TOKEN_VALUE_STRING_MAX } from './token-doc.ts';

// The PUT body for a token document (S4 P9a shared, P9b project). Both routes use this one schema, so
// they answer a bad body the same way. A body the parser refuses is 422 in the route input schema,
// before authorization and before any token read, and that answer does not depend on who asks or
// whether a project exists.

// The walker needs strict objects, so the shape is written with the same value types as the parser.
// parseTokenSaveBody is the real check (names, per-type values, duplicates, bounds); superRefine runs it.
const tokenValueShape = z.union([
  z.string().max(TOKEN_VALUE_STRING_MAX),
  z.number(),
  lengthValueSchema,
  shadowValueSchema,
]);

export const tokenSaveBodySchema = z
  .object({
    expectedRevision: z.number(),
    tokens: z.array(
      z
        .object({
          name: z.string(),
          light: tokenValueShape,
          dark: tokenValueShape.optional(),
        })
        .strict(),
    ),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (!parseTokenSaveBody(body).ok) {
      ctx.addIssue({ code: 'custom', message: 'invalid token save body' });
    }
  });
