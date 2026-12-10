import { ZodAny, ZodObject, type ZodType } from 'zod';

const STRICT_ISSUE = 'studio.strict_input_required';
const PROBE_KEY = '__studio_strict_probe__';

/** P2-R28: route/action input must be a strict Zod object (unknown keys rejected). */
export function assertStrictRouteInputSchema(schema: ZodType, label: string): void {
  if (schema instanceof ZodAny) {
    throw new Error(`${label}: ${STRICT_ISSUE} z.any is not allowed`);
  }
  if (!(schema instanceof ZodObject)) {
    throw new Error(`${label}: ${STRICT_ISSUE} input must be z.object({...}).strict()`);
  }
  const probe = schema.safeParse({ [PROBE_KEY]: true });
  if (probe.success) {
    throw new Error(`${label}: ${STRICT_ISSUE} use .strict() on z.object()`);
  }
}

export { STRICT_ISSUE };