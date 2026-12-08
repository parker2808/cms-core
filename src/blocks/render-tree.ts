import type { TreeDocument } from '../tree/schema';
import type { ComponentRegistry } from '../tree/validation';
import { readTree, type TreeResult } from '../tree/validation';
import { mergeComponentRegistry } from './registry';
import { prepareSlotsForRender, type SlotsPrepareCode } from './slots';

export type BlocksRenderErrorCode = SlotsPrepareCode;

export type BlocksRenderTreeResult =
  | { ok: true; document: TreeDocument; slots: Record<string, unknown> }
  | { ok: false; code: BlocksRenderErrorCode | import('../tree/validation').TreeErrorCode; input: unknown; nodeId?: string };

export function renderTree(
  input: unknown,
  options: {
    registry?: ComponentRegistry;
    slots?: unknown;
    includeGenericBlocks?: boolean;
  } = {},
): BlocksRenderTreeResult {
  const registry = mergeComponentRegistry(
    options.registry,
    options.includeGenericBlocks !== false,
  );
  const tree = readTree(input, registry);
  if (!tree.ok) return tree;
  const slots = prepareSlotsForRender(tree.value, options.slots);
  if (!slots.ok) {
    return { ok: false, code: slots.code, input, nodeId: slots.nodeId };
  }
  return { ok: true, document: tree.value, slots: slots.slots };
}

export type { TreeResult };