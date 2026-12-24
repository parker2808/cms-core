import { z } from 'zod';

import { defineRoute } from '../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../src/server/http/route-structured-input.ts';
import { readReleaseReview, releaseIntegrityLogCode } from '../../../../src/server/releases/review.ts';
import { writeStructuredLog } from '../../../../src/server/structured-log.ts';

// S5 P9a: GET /api/studio/review. The owner's read-only review of the next release (design section 4).
// defineRoute authorizes `release.publish` (owner only) before the handler runs. Every other signed-in
// actor gets the same 403 whatever the data holds. The response is no-store (studioJson, authenticated).
// No query parameters: an unknown one is 422 (strict query schema).
//
// An integrity failure answers the generic 500 with no internal text. Its stable code is logged, with no
// values, so an operator can see which check failed.

const ROUTE = '/api/studio/review';
const emptySchema = z.object({}).strict();

export const GET = defineRoute({
  action: 'release.publish',
  methods: ['GET'],
  input: studioRouteInputSchema(emptySchema, emptySchema, emptySchema),
  resolveResource: () => ({}),
  handler: async ({ actor, db, requestId }) => {
    try {
      return await readReleaseReview({ db, actor });
    } catch (error) {
      const code = releaseIntegrityLogCode(error);
      if (code !== null) {
        writeStructuredLog({
          level: 'error',
          event: 'studio.release.integrity',
          requestId,
          route: ROUTE,
          actor: actor.memberId,
          status: 500,
          code,
        });
      }
      throw error;
    }
  },
}).GET;
