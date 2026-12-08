import { type ComponentRegistry, starterComponentSchemas } from '@parker2808/cms-core/tree';

/** Merge cms-core starter component schemas with host registry entries. */
export function mergeBuilderRegistry(host: ComponentRegistry = {}): ComponentRegistry {
  return {
    ...Object.fromEntries(
      Object.entries(starterComponentSchemas).map(([name, props]) => [name, { props }]),
    ),
    ...host,
  };
}