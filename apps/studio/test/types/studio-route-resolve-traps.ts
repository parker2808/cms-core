/**
 * Compile-only: resolveResource may not receive route body (P2-R63 option A).
 */
import type { Resource } from '../../src/server/auth/policy.ts';
import type { RouteResolveParts } from '../../src/server/http/route-structured-input.ts';

type ExampleRouteInput = {
  query: { projectId: string };
  params: Record<string, never>;
  body: { note: string; secretProject: string };
};

type ResolveParts = RouteResolveParts<ExampleRouteInput>;

function exampleResolver(parts: ResolveParts): Resource {
  const projectId = parts.query.projectId;
  // @ts-expect-error P2-R63: body must not be visible on resolve parts
  void parts.body;
  return { projectId, scope: 'project' };
}

void exampleResolver;

type ResolvePartsMustNotIncludeBodyKey = 'body' extends keyof RouteResolveParts<ExampleRouteInput>
  ? never
  : true;
const _routeResolvePartsOmitBody: ResolvePartsMustNotIncludeBodyKey = true;
void _routeResolvePartsOmitBody;