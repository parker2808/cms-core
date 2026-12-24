import { z } from 'zod';

import { defineRoute } from '../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../src/server/http/route-structured-input.ts';
import { readReleaseReview } from '../../../../src/server/releases/review.ts';

// S5 P9a: GET /api/studio/review. The owner's read-only review of the next release (design section 4).
// defineRoute authorizes `release.publish` (owner only) before the handler runs. Every other signed-in
// actor gets the same 403 whatever the data holds, so the answer reveals nothing about projects or
// changes. The response is no-store (studioJson, authenticated). No query parameters.

const emptySchema = z.object({}).strict();

export const GET = defineRoute({
  action: 'release.publish',
  methods: ['GET'],
  input: studioRouteInputSchema(emptySchema),
  resolveResource: () => ({}),
  handler: async ({ actor, db }) => readReleaseReview({ db, actor }),
}).GET;
