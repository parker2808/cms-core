import { z } from 'zod';

import { StudioHandlerError } from '../projects/service-error.ts';

// S5 P9b (design 2.3, R2.1): the publish request. The body is the strict { draftSetChecksum, notes? } schema,
// and the Idempotency-Key header is read on its own. Both are checked here before publishRelease sees them, so
// a body the schema refuses is 422 for every signed-in actor, before authorization (defineRoute parses the body
// first, as for the revert routes). The service checks the same key shape again; that is a backstop only.

/** The notes column is VARCHAR(2000), which counts characters (code points), not UTF-16 units. */
export const PUBLISH_NOTES_MAX_CHARS = 2000;

const CHECKSUM_RE = /^[0-9a-f]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const publishBodySchema = z
  .object({
    draftSetChecksum: z.string().regex(CHECKSUM_RE),
    notes: z
      .string()
      .refine((value) => Array.from(value).length <= PUBLISH_NOTES_MAX_CHARS, {
        message: 'notes is longer than 2000 characters',
      })
      .nullish(),
  })
  .strict();

export type PublishBody = z.infer<typeof publishBodySchema>;

/**
 * The Idempotency-Key header: exactly one lowercase UUID. Missing, uppercase, repeated or any other value is
 * 422 invalid_body. The value is never echoed back.
 */
export function readPublishIdempotencyKey(headers: Headers): string {
  const value = headers.get('idempotency-key');
  if (value === null || !UUID_RE.test(value)) {
    throw new StudioHandlerError({ code: 'VALIDATION_ERROR', reason: 'invalid_body' });
  }
  return value;
}
