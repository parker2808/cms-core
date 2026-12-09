import { prepareSlotsForRender } from '@parker2808/cms-core/blocks';
import type { ComponentRegistry, TreeDocument, TreeErrorCode, TreeResult } from '@parker2808/cms-core/tree';
import { readTree } from '@parker2808/cms-core/tree';

type SlotsPrepareFailure = Extract<
  ReturnType<typeof prepareSlotsForRender>,
  { ok: false }
>;

export type PageTreeSaveValidation =
  | { ok: true }
  | { ok: false; code: 'DUPLICATE_SLOT'; detail: SlotsPrepareFailure }
  | { ok: false; code: TreeErrorCode; detail: Extract<TreeResult<TreeDocument>, { ok: false }> };

export function validatePageTreeAtSave(
  tree: unknown,
  registry: ComponentRegistry,
): PageTreeSaveValidation {
  const draft = readTree(tree, registry);
  if (!draft.ok) {
    return { ok: false, code: draft.code, detail: draft };
  }
  const slots = prepareSlotsForRender(draft.value, {});
  if (!slots.ok && slots.code === 'DUPLICATE_SLOT') {
    return { ok: false, code: 'DUPLICATE_SLOT', detail: slots };
  }
  return { ok: true };
}
