import { z } from 'zod';

import { getClientIp } from '../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../src/server/http/route-structured-input.ts';
import { createProject } from '../../../../src/server/projects/create-project.ts';
import { releasePort } from '../../../../src/server/projects/project-resource.ts';
import {
  projectCreateBodySchema,
  projectKeySchema,
} from '../../../../src/server/projects/project-validation.ts';
import { listProjects } from '../../../../src/server/projects/read-projects.ts';

const listQuerySchema = z
  .object({
    cursor: projectKeySchema.optional(),
    status: z.enum(['active', 'archived']).optional(),
  })
  .strict();

const emptySchema = z.object({}).strict();

export const GET = defineRoute({
  action: 'project.read',
  methods: ['GET'],
  input: studioRouteInputSchema(emptySchema, listQuerySchema),
  resolveResource: () => ({ scope: 'shared' as const }),
  handler: async ({ input, actor, db, requestId, request }) =>
    listProjects(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      input.query,
    ),
}).GET;

export const POST = defineRoute({
  action: 'project.manage',
  methods: ['POST'],
  input: studioRouteInputSchema(projectCreateBodySchema),
  resolveResource: () => ({}),
  handler: async ({ input, actor, db, requestId, request }) =>
    createProject(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      input.body,
    ),
}).POST;
