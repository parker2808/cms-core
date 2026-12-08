import type { ComponentRegistry, DraftTransport } from '@parker2808/cms-core/tree';

/** Host-supplied component registry for builder validation (same contract as cms-core `./tree`). */
export type BuilderRegistry = ComponentRegistry;

/** Load/save transport for draft autosave (same contract as cms-core `./tree` `DraftTransport`). */
export type { DraftTransport };
