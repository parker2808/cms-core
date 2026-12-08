import type { ComponentRegistry } from '../tree/validation';
import { genericBlockPropSchemas } from './schemas';

export const GENERIC_BLOCK_TYPES = [
  'page-header',
  'prose',
  'cta-band',
  'slot',
] as const;

export type GenericBlockType = (typeof GENERIC_BLOCK_TYPES)[number];

export const genericComponentRegistry: ComponentRegistry = Object.fromEntries(
  Object.entries(genericBlockPropSchemas).map(([type, props]) => [
    type,
    { props, role: type === 'page-header' ? 'h1' : 'optional' },
  ]),
);

export function mergeComponentRegistry(
  host: ComponentRegistry = {},
  includeGenericBlocks = true,
): ComponentRegistry {
  if (!includeGenericBlocks) return host;
  return { ...genericComponentRegistry, ...host };
}