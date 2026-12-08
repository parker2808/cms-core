import type { TreeDocument, TreeNode } from '../tree/schema';
import { resolveResponsive } from '../tree/validation';
import { assertSafeSlotsMap } from './shared';

export type SlotsPrepareCode = 'INVALID_SLOTS_MAP' | 'MISSING_REQUIRED_SLOT' | 'DUPLICATE_SLOT';

export type SlotsPrepareResult =
  | { ok: true; slots: Record<string, unknown> }
  | { ok: false; code: SlotsPrepareCode; nodeId?: string };

export function collectSlotNodes(root: TreeNode): Array<{ nodeId: string; name: string; required: boolean }> {
  const found: Array<{ nodeId: string; name: string; required: boolean }> = [];
  const stack: TreeNode[] = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === 'component' && node.componentType === 'slot') {
      const props = resolveResponsive(node.responsive, 'mobile');
      found.push({
        nodeId: node.id,
        name: String(props.name),
        required: props.required === true,
      });
    } else if (node.type === 'page') stack.push(...node.sections);
    else if (node.type === 'section' || node.type === 'column') stack.push(...node.content);
    else if (node.type === 'row') stack.push(...node.columns);
    else if (node.type === 'grid') stack.push(...node.items);
  }
  return found;
}

export function findDuplicateSlotNames(
  slotsInTree: Array<{ nodeId: string; name: string }>,
): string | undefined {
  const seen = new Set<string>();
  for (const { name } of slotsInTree) {
    if (seen.has(name)) return name;
    seen.add(name);
  }
  return undefined;
}

export function prepareSlotsForRender(
  document: TreeDocument,
  slotsInput: unknown,
): SlotsPrepareResult {
  const safe = assertSafeSlotsMap(slotsInput);
  if (!safe.ok) return { ok: false, code: safe.code };
  const slotNodes = collectSlotNodes(document.root);
  const duplicate = findDuplicateSlotNames(slotNodes);
  if (duplicate) return { ok: false, code: 'DUPLICATE_SLOT' };
  for (const slot of slotNodes) {
    if (!slot.required) continue;
    if (!Object.hasOwn(safe.value, slot.name)) {
      return { ok: false, code: 'MISSING_REQUIRED_SLOT', nodeId: slot.nodeId };
    }
    const value = safe.value[slot.name];
    if (value === null || value === undefined) {
      return { ok: false, code: 'MISSING_REQUIRED_SLOT', nodeId: slot.nodeId };
    }
  }
  return { ok: true, slots: safe.value };
}