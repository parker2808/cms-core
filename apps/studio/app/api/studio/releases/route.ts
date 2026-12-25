import { z } from 'zod';

import { getClientIp } from '../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../src/server/http/route-structured-input.ts';
import { publishRelease } from '../../../../src/server/releases/publish.ts';
import { publishBodySchema, readPublishIdempotencyKey } from '../../../../src/server/releases/publish-body.ts';

// S5 P9b: POST /api/studio/releases publishes the next release (publishRelease, design 2.3). Owner only
// (release.publish): every other signed-in actor is 403 and anonymous is 401, before any read. The body is the
// strict { draftSetChecksum, notes? } schema and the Idempotency-Key header is a lowercase UUID; either one wrong
// is 422. A new release answers 201 with { id, seq }. A replay of the same key and body answers 201 with the
// release it made. The route is no-store (studioJson, authenticated).
//
// maxDuration covers the service's worst case: a sizing read (at most 15 s), then one attempt that can run for
// its 18 s cap after a 5 s wait for the connection, and a retry only when the first attempt ended before 15 s.
// That is at most 38 s, so 60 s leaves margin (design 2.3, R1.3 item 5). Vercel Hobby's limit is 60 s.
export const maxDuration = 60;

const emptySchema = z.object({}).strict();

export const POST = defineRoute({
  action: 'release.publish',
  methods: ['POST'],
  successStatus: 201,
  input: studioRouteInputSchema(publishBodySchema, emptySchema, emptySchema),
  resolveResource: () => ({}),
  handler: async ({ input, actor, db, requestId, request }) => {
    const idempotencyKey = readPublishIdempotencyKey(request.headers);
    const result = await publishRelease(
      { db, actor, requestId, clientIp: getClientIp(request) },
      { idempotencyKey, draftSetChecksum: input.body.draftSetChecksum, notes: input.body.notes },
    );
    return { id: result.id, seq: result.seq };
  },
}).POST;
