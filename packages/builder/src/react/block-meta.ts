import type { BlockCatalog } from '@parker2808/cms-builder/core';
import { mergeBuilderRegistry } from '@parker2808/cms-builder/core';
import type { ComponentRegistry } from '@parker2808/cms-core/tree';

import type { BuilderBlockMetaPort } from './ports';

export type CreateBlockMetaOptions = {
  hostRegistry?: ComponentRegistry;
  componentLabels?: Record<string, string>;
  hostFieldLabels?: Record<string, string>;
};

/** Build the block meta port from cms-core registry merge and B1 catalog. */
export function createBlockMetaPort(
  catalog: BlockCatalog,
  options: CreateBlockMetaOptions = {},
): BuilderBlockMetaPort {
  const registry = mergeBuilderRegistry(options.hostRegistry);
  const kinds = new Set(catalog.hostComponentKinds);
  return {
    catalog,
    registry,
    isHostComponent: (componentType) => kinds.has(componentType),
    componentLabel: (componentType) => options.componentLabels?.[componentType],
    hostFieldLabel: (key) => options.hostFieldLabels?.[key],
  };
}