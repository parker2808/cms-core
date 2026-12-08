import type { ComponentRegistry, DraftTransport } from '@parker2808/cms-core/tree';

/** Stable object identity for packed consumers that import both `./core` and `./react`. */
export const builderCoreSingleton = { id: '@parker2808/cms-builder/core#0' };

/** String marker derived from `builderCoreSingleton` for log-friendly assertions. */
export const BUILDER_CORE_MODULE_ID = builderCoreSingleton.id;

/** Host-supplied component registry for builder validation (same contract as cms-core `./tree`). */
export type BuilderRegistry = ComponentRegistry;

/** Load/save transport for draft autosave (same contract as cms-core `./tree` `DraftTransport`). */
export type { DraftTransport };

export { clearRecovery, readRecovery, recoveryKey, writeRecovery } from './autosave/recovery';
export {
  type ActivateBuilderDraft,
  activateBuilderDraft,
  type BuilderDraftResponse,
  type LoadBuilderDraft,
  type MutateBuilderDraft,
  type PublishBuilderDraft,
  publishBuilderDraft,
  readActiveBuilderDraft,
  type RestoreBuilderVersion,
  restoreBuilderVersion,
  type SaveBuilderDraft,
  saveBuilderDraft,
} from './autosave/transport';
export { type BuilderCommand, type BuilderState, reduceBuilderCommand } from './canvas/commands';
export {
  children,
  type CompositionError,
  type CompositionResult,
  type Destination,
  findNode,
  insertNode,
  moveNode,
  outline,
  type OutlineItem,
  removeNode,
  reorderNode,
  type Slot,
  validDestinations,
} from './canvas/model';
export { commitComposition, commitProperty } from './history/adapter';
export { navigateOutline, type Navigation, visibleOutline } from './layers/keyboard';
export {
  type BuiltinPaletteKind,
  newNode,
  type PaletteKind,
  paletteKinds,
} from './palette/catalog';
export type { BlockCatalog, BuilderPorts, RecoveryStorage } from './ports';
export {
  candidateProperty,
  initialValue,
  optionalGroups,
  propertyFields,
  propertyJson,
  propertyLabel,
  propertySchema,
  schemaAt,
  setAt,
  valueAt,
} from './properties/editor-model';
export { mergeBuilderRegistry } from './properties/registry';