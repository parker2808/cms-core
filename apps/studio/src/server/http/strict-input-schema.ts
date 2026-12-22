import { ZodAny, ZodObject, type ZodType } from 'zod';

const STRICT_ISSUE = 'studio.strict_input_required';
/**
 * Depth cap. Every step counts once: wrappers, arrays, tuple items, union and intersection
 * branches, pipe sides and lazies.
 */
const MAX_WALK_DEPTH = 32;
const LEAF_KIND =
  /^(string|number|bigint|boolean|date|null|undefined|literal|enum|nan|template_literal|never)$/;
const WRAPPER_KIND = ['optional', 'nullable', 'default', 'prefault', 'nonoptional', 'readonly'];

type WalkDef = {
  type: string;
  shape?: Record<string, ZodType>;
  catchall?: ZodType;
  element?: ZodType;
  items?: ZodType[];
  rest?: ZodType | null;
  options?: ZodType[];
  left?: ZodType;
  right?: ZodType;
  innerType?: ZodType;
  in?: ZodType;
  out?: ZodType;
};
type LazyNode = ZodType & { _zod: { innerType: ZodType } };
type Fail = (at: string, reason: string) => never;

/**
 * Fail-closed walk. Follows strict objects, arrays, tuples, unions, intersections, wrappers, pipes
 * and lazies; any other kind throws (catch, z.preprocess, any, unknown, record, custom, ...).
 * A trailing .transform() is allowed. Not covered: .default(value) returns its value unvalidated;
 * .overwrite() reshapes values inside checks and keeps the schema kind.
 */
function walk(node: ZodType, path: string, depth: number, seen: Set<ZodType>, fail: Fail): void {
  if (depth > MAX_WALK_DEPTH) fail(path, `nesting is deeper than ${MAX_WALK_DEPTH} levels`);
  if (seen.has(node)) return;
  seen.add(node);
  const def = node.def as WalkDef;
  const next = (child: ZodType, at: string) => walk(child, at, depth + 1, seen, fail);
  if (LEAF_KIND.test(def.type)) return;
  if (WRAPPER_KIND.includes(def.type)) return next(def.innerType!, path);
  if (def.type === 'lazy') return next((node as LazyNode)._zod.innerType, path);
  if (def.type === 'array') return next(def.element!, `${path}[]`);
  if (def.type === 'union') return (def.options ?? []).forEach((option) => next(option, path));
  if (def.type === 'intersection') return [def.left!, def.right!].forEach((s) => next(s, path));
  if (def.type === 'tuple') {
    (def.items ?? []).forEach((item, index) => next(item, `${path}[${index}]`));
    if (def.rest) next(def.rest, `${path}[]`);
    return;
  }
  if (def.type === 'pipe') {
    next(def.in!, path);
    if (def.out!.def.type !== 'transform') next(def.out!, path);
    return;
  }
  if (def.type !== 'object') fail(path, `unsupported schema "${def.type}"`);
  if (def.catchall?.def.type !== 'never') fail(path, 'unknown keys pass (use .strict())');
  for (const [key, value] of Object.entries(def.shape ?? {})) {
    next(value, path ? `${path}.${key}` : key);
  }
}

/** P2-R28: route/action input must be a strict Zod object (unknown keys rejected). */
export function assertStrictRouteInputSchema(schema: ZodType, label: string): void {
  if (schema instanceof ZodAny) {
    throw new Error(`${label}: ${STRICT_ISSUE} z.any is not allowed`);
  }
  if (!(schema instanceof ZodObject)) {
    throw new Error(`${label}: ${STRICT_ISSUE} input must be z.object({...}).strict()`);
  }
  const emptyPartAllowed =
    label.endsWith('.query') || label.endsWith('.params') || label.endsWith('.body');
  if (Object.keys(schema.shape).length === 0 && !emptyPartAllowed) {
    throw new Error(`${label}: ${STRICT_ISSUE} input object must declare fields`);
  }
  const fail: Fail = (at, reason) => {
    throw new Error(
      `${label}: ${STRICT_ISSUE} at ${at || '(root)'}: ${reason}; must be z.object().strict()`,
    );
  };
  walk(schema, '', 0, new Set(), fail);
}

export { STRICT_ISSUE };
