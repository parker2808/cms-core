import { z } from 'zod';

import { getClientIp } from '../../../../../src/server/audit/client-ip.ts';
import { defineRoute } from '../../../../../src/server/http/define-route.ts';
import { studioRouteInputSchema } from '../../../../../src/server/http/route-structured-input.ts';
import { releasePort, resolveProjectResource } from '../../../../../src/server/projects/project-resource.ts';
import {
  projectKeySchema,
  projectUpdateBodySchema,
} from '../../../../../src/server/projects/project-validation.ts';
import { getProject } from '../../../../../src/server/projects/read-projects.ts';
import { updateProject } from '../../../../../src/server/projects/update-project.ts';

const emptySchema = z.object({}).strict();
const keyParamsSchema = z.object({ key: projectKeySchema }).strict();

export const GET = defineRoute({
  action: 'project.read',
  methods: ['GET'],
  input: studioRouteInputSchema(emptySchema, emptySchema, keyParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    getProject(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      input.params.key,
    ),
}).GET;

export const PATCH = defineRoute({
  action: 'project.manage',
  methods: ['PATCH'],
  input: studioRouteInputSchema(projectUpdateBodySchema, emptySchema, keyParamsSchema),
  resolveResource: ({ params }, { db }) => resolveProjectResource(db, params.key),
  handler: async ({ input, actor, db, requestId, request }) =>
    updateProject(
      { db, actor, requestId, clientIp: getClientIp(request), releases: releasePort },
      input.params.key,
      input.body,
    ),
}).PATCH;
