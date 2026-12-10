import { z } from 'zod';

import { defineRoute } from '../../../../../src/server/http/define-route.ts';

const echoInput = z
  .object({
    ping: z.string().min(1),
    projectId: z.string().optional(),
  })
  .strict();

const routes = defineRoute({
  action: 'settings.manage',
  methods: ['POST'],
  input: echoInput,
  resolveResource: (input) =>
    input.projectId !== undefined
      ? { projectId: input.projectId, scope: 'project' }
      : { scope: 'shared' },
  handler: async ({ input, actor, requestId }) => ({
    ping: input.ping,
    memberId: actor.memberId,
    requestId,
  }),
});

export const POST = routes.POST;