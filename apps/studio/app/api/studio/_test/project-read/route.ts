import { z } from 'zod';

import { defineRoute } from '../../../../../src/server/http/define-route.ts';

const queryInput = z
  .object({
    projectId: z.string().min(1),
  })
  .strict();

const routes = defineRoute({
  action: 'project.read',
  methods: ['GET'],
  input: queryInput,
  resolveResource: (input) => ({ projectId: input.projectId, scope: 'project' }),
  handler: async ({ input }) => ({ projectId: input.projectId }),
});

export const GET = routes.GET;