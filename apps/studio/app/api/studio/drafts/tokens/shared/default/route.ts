import { lengthValueSchema, shadowValueSchema } from '@parker2808/cms-core/release';
import { z } from 'zod';

import { getClientIp } from '../../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../../src/server/http/route-structured-input.ts';
import { noReleases } from '../../../../../../../src/server/projects/project-resource.ts';
import { saveTokens } from '../../../../../../../src/server/tokens/save-tokens.ts';
import { parseTokenSaveBody, TOKEN_VALUE_STRING_MAX } from '../../../../../../../src/server/tokens/token-doc.ts';

// S4 P9a: PUT /api/studio/drafts/tokens/shared/default replaces the shared token document (saveTokens, P7).
// The shared layer is owner-only (draft.edit.shared). The body is checked by parseTokenSaveBody (P5)
// in the input schema, so a bad body is 422 before authorization and before any token read, and is the
// same answer for every signed-in actor. The handler parses it again to get the typed document.
// The body never carries scope: the route is the shared layer.

const emptySchema = z.object({}).strict();

// The walker needs strict objects, so the shape is written with the same value types as the parser.
// parseTokenSaveBody is the real check (names, per-type values, duplicates, bounds); superRefine runs it.
const tokenValueShape = z.union([
  z.string().max(TOKEN_VALUE_STRING_MAX),
  z.number(),
  lengthValueSchema,
  shadowValueSchema,
]);

const tokenSaveBodySchema = z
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

export const PUT = defineRoute({
  action: 'draft.edit.shared',
  methods: ['PUT'],
  input: studioRouteInputSchema(tokenSaveBodySchema, emptySchema, emptySchema),
  resolveResource: () => ({ scope: 'shared' }),
  handler: async ({ input, actor, db, requestId, request }) => {
    const parsed = parseTokenSaveBody(input.body);
    if (!parsed.ok) {
      // Not reachable: the input schema ran the same parse and answered 422 already.
      throw new Error('studio.token_body_unparsed');
    }
    return saveTokens(
      { db, actor, requestId, clientIp: getClientIp(request), releases: noReleases },
      { scope: 'shared' },
      { expectedRevision: parsed.expectedRevision, doc: parsed.doc },
    );
  },
}).PUT;
