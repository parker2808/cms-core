import { z } from 'zod';

import { getClientIp } from '../../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../../src/server/http/route-structured-input.ts';
import { releasePort } from '../../../../../../src/server/projects/project-resource.ts';
import { releaseIdParamSchema } from '../../../../../../src/server/releases/read-releases.ts';
import { restoreBodySchema } from '../../../../../../src/server/releases/restore-body.ts';
import { restoreReleaseToDrafts } from '../../../../../../src/server/releases/restore-to-draft.ts';

// S5 P12: POST /api/studio/releases/[id]/restore-to-draft sets every non-archived token draft to the content of
// release [id] (restoreReleaseToDrafts, design 2.5). Owner only (release.rollback, with draft.edit.shared checked in
// the service): every other signed-in actor is 403 and anonymous is 401, before any read. The body is the strict
// { expectedDraftSetChecksum } schema, the value the owner read on /review; an unknown key or a malformed checksum is
// 422. An unknown id is 404, and a malformed id is 422. A checksum that no longer matches the current state is 409
// stale. Answers 200 with the restored release's seq, the number of drafts written, the dropped names and the archived
// keys that were skipped.
//
// maxDuration covers the service's worst case: a sizing read (at most 10 s), then one write transaction capped at
// 18 s. That is at most 28 s, so 60 s leaves margin (Vercel Hobby's limit is 60 s).
export const maxDuration = 60;

const emptySchema = z.object({}).strict();
const paramsSchema = z.object({ id: releaseIdParamSchema }).strict();

export const POST = defineRoute({
  action: 'release.rollback',
  methods: ['POST'],
  input: studioRouteInputSchema(restoreBodySchema, emptySchema, paramsSchema),
  resolveResource: () => ({}),
  handler: async ({ input, actor, db, requestId, request }) =>
    restoreReleaseToDrafts(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      { releaseId: input.params.id, expectedDraftSetChecksum: input.body.expectedDraftSetChecksum },
    ),
}).POST;
