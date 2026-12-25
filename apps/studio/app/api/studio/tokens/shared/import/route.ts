import { z } from 'zod';

import { getClientIp } from '../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../src/server/http/route-structured-input.ts';
import { releasePort } from '../../../../../../src/server/projects/project-resource.ts';
import { applyTokenImport, previewTokenImport } from '../../../../../../src/server/tokens/import-tokens.ts';
import { tokenImportBodySchema } from '../../../../../../src/server/tokens/token-import-body.ts';

// S4 P12a: POST /api/studio/tokens/shared/import previews a pasted theme CSS against the shared layer
// (previewTokenImport, P11), or applies it when the body has `apply` (applyTokenImport, P11).
// The shared layer is owner-only for both steps (draft.edit.shared), as for the shared save (P9a). The body
// is checked in the input schema (token-import-body.ts): a bad body, or css over 60000 characters, is 422 for
// every signed-in actor before authorization. The server parses the CSS itself; the client's counts are never
// trusted. A preview writes nothing. An apply that is stale is 409 and writes and audits nothing. The response
// carries what the service returns: counts and name lists. Accepted names are token names from the schema.
// Ignored entries are either such a name (a value the validator refused) or the first 80 characters of an
// ignored selector, at-rule prelude or custom-property name: up to 80 characters of pasted text that was not
// accepted. For malformed CSS it can include part of a value. It goes only to the caller and is not stored or
// logged by the route; any UI must render it as text. The response has no field holding the full paste. The body never carries scope.

const emptySchema = z.object({}).strict();

export const POST = defineRoute({
  action: 'draft.edit.shared',
  methods: ['POST'],
  input: studioRouteInputSchema(tokenImportBodySchema, emptySchema, emptySchema),
  resolveResource: () => ({ scope: 'shared' }),
  handler: async ({ input, actor, db, requestId, request }) => {
    const ctx = { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort };
    const target = { scope: 'shared' } as const;
    const { css, apply } = input.body;

    if (apply === undefined) {
      const result = await previewTokenImport(ctx, target, css);
      if (!result.ok) {
        // Not reachable: the input schema caps css at the parser's own limit, and answered 422 already.
        throw new Error('studio.import_css_unparsed');
      }
      return result.preview;
    }

    const result = await applyTokenImport(ctx, target, { css, expectedRevision: apply.expectedRevision });
    if (!result.ok) {
      // Not reachable, as above.
      throw new Error('studio.import_css_unparsed');
    }
    return {
      scope: result.scope,
      revision: result.revision,
      changed: result.changed,
      acceptedCount: result.acceptedCount,
      ignoredCount: result.ignoredCount,
    };
  },
}).POST;
