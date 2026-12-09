import type { ComponentRegistry, TreeDocument, TreeResult } from '@parker2808/cms-core/tree';
import { validateTreeForPublish } from '@parker2808/cms-core/tree';

export type PageTreeSaveValidation =
  | { ok: true }
  | { ok: false; code: 'DUPLICATE_SLOT'; detail: Extract<TreeResult<TreeDocument>, { ok: false }> };

export function validatePageTreeAtSave(
  tree: unknown,
  registry: ComponentRegistry,
): PageTreeSaveValidation {
  const result = validateTreeForPublish(tree, registry);
  if (!result.ok && result.code === 'DUPLICATE_SLOT') {
    return { ok: false, code: 'DUPLICATE_SLOT', detail: result };
  }
  return { ok: true };
}