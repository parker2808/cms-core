import { z } from 'zod';

import { defineRoute } from '../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../src/server/http/route-structured-input.ts';

const queryInput = studioRouteInputSchema(
  z.object({}).strict(),
  z.object({ projectId: z.string().min(1) }).strict(),
);

const routes = defineRoute({
  action: 'project.read',
  methods: ['GET'],
  input: queryInput,
  resolveResource: ({ query }) => ({ projectId: query.projectId, scope: 'project' }),
  handler: async ({ input }) => ({ projectId: input.query.projectId }),
});

export const GET = routes.GET;