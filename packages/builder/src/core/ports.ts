import type { ComponentRegistry } from '@parker2808/cms-core/tree';

/** Host block catalog: palette kinds and default props for host components. */
export type BlockCatalog = {
  readonly hostComponentKinds: readonly string[];
  hostDefaults(componentType: string): Record<string, unknown> | undefined;
};

/** Shared host ports for builder logic (no module singletons). */
export type BuilderPorts = {
  registry: ComponentRegistry;
  catalog: BlockCatalog;
};

/** Key/value storage for client recovery (for example `localStorage`). */
export type RecoveryStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};