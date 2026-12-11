import { z } from 'zod';

import { defineRoute } from '../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../src/server/http/route-structured-input.ts';

const echoInput = studioRouteInputSchema(
  z.object({ ping: z.string().min(1) }).strict(),
  z
    .object({
      projectId: z.string().optional(),
    })
    .strict(),
);

const routes = defineRoute({
  action: 'settings.manage',
  methods: ['POST'],
  input: echoInput,
  resolveResource: ({ query }) =>
    query.projectId !== undefined && query.projectId !== ''
      ? { projectId: query.projectId, scope: 'project' }
      : { scope: 'shared' },
  handler: async ({ input, actor, requestId }) => ({
    ping: input.body.ping,
    memberId: actor.memberId,
    requestId,
  }),
});

export const POST = routes.POST;