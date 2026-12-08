import type { PaletteKind } from '@parker2808/cms-builder/core';
import type { TreeNode } from '@parker2808/cms-core/tree';

import type { BuilderBlockMetaPort, BuilderMessageKey, BuilderTranslate } from '../ports';

const BUILTIN_LABEL_KEYS: Record<string, BuilderMessageKey> = {
  page: 'palette.page',
  section: 'palette.section',
  row: 'palette.row',
  grid: 'palette.grid',
  column: 'palette.column',
  heading: 'palette.heading',
  paragraph: 'palette.paragraph',
  image: 'palette.image',
  button: 'palette.button',
  divider: 'palette.divider',
  spacer: 'palette.spacer',
  'legacy-component': 'palette.legacy-component',
} as const;

export function builderNodeLabels(t: BuilderTranslate): Record<string, string> {
  return Object.fromEntries(
    Object.entries(BUILTIN_LABEL_KEYS).map(([kind, key]) => [kind, t(key)]),
  );
}

export function paletteLabel(
  kind: PaletteKind,
  t: BuilderTranslate,
  blockMeta: BuilderBlockMetaPort,
): string {
  if (blockMeta.isHostComponent(kind)) {
    return blockMeta.componentLabel(kind) ?? kind;
  }
  const key = BUILTIN_LABEL_KEYS[kind as keyof typeof BUILTIN_LABEL_KEYS];
  return key ? t(key) : kind;
}

export function nodeLabel(
  node: TreeNode,
  t: BuilderTranslate,
  blockMeta: BuilderBlockMetaPort,
): string {
  if (node.type === 'component') {
    if (blockMeta.isHostComponent(node.componentType)) {
      return blockMeta.componentLabel(node.componentType) ?? node.componentType;
    }
    const key = BUILTIN_LABEL_KEYS[node.componentType as keyof typeof BUILTIN_LABEL_KEYS];
    if (key) return t(key);
    return node.componentType;
  }
  const key = BUILTIN_LABEL_KEYS[node.type as keyof typeof BUILTIN_LABEL_KEYS];
  return key ? t(key) : node.type;
}