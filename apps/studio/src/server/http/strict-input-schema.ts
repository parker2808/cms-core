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
  const shapeKeys = Object.keys(schema.shape);
  if (shapeKeys.length === 0) {
    if (label.endsWith('.query') || label.endsWith('.params') || label.endsWith('.body')) {
      const emptyProbe = schema.safeParse({ [PROBE_KEY]: true });
      if (emptyProbe.success) {
        throw new Error(`${label}: ${STRICT_ISSUE} use .strict() on z.object()`);
      }
      return;
    }
    throw new Error(`${label}: ${STRICT_ISSUE} input object must declare fields`);
  }
  const sample: Record<string, unknown> = { [PROBE_KEY]: true };
  for (const key of shapeKeys) {
    const field = schema.shape[key]!;
    const trial = field.safeParse(undefined);
    if (trial.success) {
      sample[key] = trial.data;
      continue;
    }
    const stringTrial = field.safeParse('x');
    if (stringTrial.success) {
      sample[key] = stringTrial.data;
      continue;
    }
    const numberTrial = field.safeParse(1);
    if (numberTrial.success) {
      sample[key] = numberTrial.data;
      continue;
    }
    if (field instanceof ZodObject && Object.keys(field.shape).length === 0) {
      sample[key] = {};
      continue;
    }
    throw new Error(`${label}: ${STRICT_ISSUE} could not build probe input`);
  }
  const probe = schema.safeParse(sample);
  if (probe.success) {
    throw new Error(`${label}: ${STRICT_ISSUE} use .strict() on z.object()`);
  }
}

export { STRICT_ISSUE };