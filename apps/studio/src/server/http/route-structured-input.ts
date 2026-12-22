import { z, type ZodObject, type ZodRawShape, type ZodType } from 'zod';

import { assertStrictRouteInputSchema } from './strict-input-schema.ts';

/** P2-R63 option A: route parse output is split; authz uses query/params only. */
export type RouteStructuredInput = {
  query: unknown;
  params: unknown;
  body: unknown;
};

export type RouteResolveParts<TInput extends RouteStructuredInput> = Pick<TInput, 'query' | 'params'>;

const ROUTE_PART_KEYS = ['query', 'params', 'body'] as const;

const emptyPart = z.object({}).strict();

/** Build a strict zod schema for defineRoute ({ query, params, body }). */
export function studioRouteInputSchema<
  TBody extends ZodRawShape,
  TQuery extends ZodRawShape,
  TParams extends ZodRawShape,
>(
  body: ZodObject<TBody>,
  query: ZodObject<TQuery> = emptyPart as ZodObject<TQuery>,
  params: ZodObject<TParams> = emptyPart as ZodObject<TParams>,
) {
  return z
    .object({
      query,
      params,
      body,
    })
    .strict();
}

/** Reject route schemas that are not strict { query, params, body } objects (P2-R6). */
export function assertRouteStructuredInputSchema(schema: ZodType, label: string): void {
  if (!(schema instanceof z.ZodObject)) {
    throw new Error(
      `${label}: studio.route_input_required input must be z.object({ query, params, body }).strict()`,
    );
  }
  const shape = schema.shape;
  for (const key of ROUTE_PART_KEYS) {
    if (!(key in shape)) {
      throw new Error(`${label}: studio.route_input_required missing "${key}" on route input schema`);
    }
    const part = shape[key];
    if (!(part instanceof z.ZodObject)) {
      throw new Error(`${label}: studio.route_input_required "${key}" must be z.object().strict()`);
    }
    assertStrictRouteInputSchema(part, `${label}.${key}`);
    // The strict probe only samples inputs, so catchall or loose parts can pass it and keep undeclared keys (P2-R63).
    if (!(part.def.catchall instanceof z.ZodNever)) {
      throw new Error(`${label}: studio.route_input_required "${key}" must be z.object().strict()`);
    }
  }
  const body = shape.body;
  if (body instanceof z.ZodObject && Object.hasOwn(body.shape, 'projectId')) {
    throw new Error(
      `${label}: studio.route_input_required body must not declare "projectId" (P2-R63); take it from path or query`,
    );
  }
  const extraProbe = schema.safeParse({
    query: {},
    params: {},
    body: {},
    __studio_route_extra__: true,
  });
  if (extraProbe.success) {
    throw new Error(`${label}: studio.route_input_required use .strict() on route wrapper object`);
  }
}