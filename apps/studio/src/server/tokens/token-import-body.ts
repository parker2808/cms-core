import { z } from 'zod';

import { REVISION_MAX } from '../projects/project-validation.ts';
import { IMPORT_CSS_MAX_LENGTH } from './import-css.ts';

// The POST body for a token import (S4 P12a shared, P12b project). Both routes use this one schema, so
// they answer a bad body the same way. A body refused here is 422 in the route input schema, before
// authorization and before any token read, and that answer does not depend on who asks or whether a
// project exists. `css` is capped at 60000 characters here; the parser checks the same limit again
// (import-css.ts), so a length the schema lets through is never refused later for length.
// Without `apply` the route previews and writes nothing. With `apply` it writes at expectedRevision.
// The body never carries scope: the route is the layer.

export const tokenImportBodySchema = z
  .object({
    css: z.string().max(IMPORT_CSS_MAX_LENGTH),
    apply: z
      .object({
        expectedRevision: z.number().int().min(0).max(REVISION_MAX),
      })
      .strict()
      .optional(),
  })
  .strict();
