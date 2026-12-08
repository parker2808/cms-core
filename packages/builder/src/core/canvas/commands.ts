import {
  applyTreeOperation,
  type ComponentRegistry,
  readTree,
  type TreeDocument,
  type TreeNode,
} from '@parker2808/cms-core/tree';

import {
  type CompositionResult,
  type Destination,
  findNode,
  insertNode,
  moveNode,
  removeNode,
  reorderNode,
} from './model';

export type BuilderState = { document: TreeDocument; selectedId: string };
export type BuilderCommand =
  | { type: 'insert'; node: TreeNode; destination: Destination }
  | { type: 'move'; id: string; destination: Destination }
  | { type: 'remove'; id: string }
  | { type: 'duplicate'; id: string; ids: string[] }
  | { type: 'reorder'; id: string; direction: -1 | 1 }
  | { type: 'select'; id: string }
  | { type: 'replace'; document: TreeDocument; selectedId: string };

export function reduceBuilderCommand(
  state: BuilderState,
  command: BuilderCommand,
  registry: ComponentRegistry,
): CompositionResult {
  const { document } = state;
  switch (command.type) {
    case 'insert':
      return insertNode(document, command.node, command.destination, registry);
    case 'move':
      return moveNode(document, command.id, command.destination, registry);
    case 'remove':
      return removeNode(document, command.id, registry);
    case 'duplicate': {
      let index = 0;
      const result = applyTreeOperation(
        document,
        { kind: 'duplicate', nodeId: command.id, allocateId: () => command.ids[index++]! },
        registry,
      );
      return result.ok && index === command.ids.length
        ? { ok: true, document: result.value, selectedId: command.ids[0]! }
        : { ok: false, document, reason: 'INVALID_TREE' };
    }
    case 'reorder':
      return reorderNode(document, command.id, command.direction, registry);
    case 'select':
      return findNode(document, command.id)
        ? { ok: true, document, selectedId: command.id }
        : { ok: false, document, reason: 'NOT_FOUND' };
    case 'replace': {
      const draft = readTree(command.document, registry);
      return draft.ok && findNode(draft.value, command.selectedId)
        ? { ok: true, document: draft.value, selectedId: command.selectedId }
        : { ok: false, document, reason: 'INVALID_TREE' };
    }
  }
}