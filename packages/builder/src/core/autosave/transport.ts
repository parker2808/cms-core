import {
  type BuilderDraftSnapshot,
  type ComponentRegistry,
  type DraftSnapshot,
  readTree,
  type TreeDocument,
} from '@parker2808/cms-core/tree';

export type BuilderDraftResponse = {
  mode: 'legacy' | 'tree';
  revision: string;
  tree: TreeDocument | null;
};

export type LoadBuilderDraft = (pageKey: string) => Promise<BuilderDraftResponse>;

export type MutateBuilderDraft = (
  pageKey: string,
  tree: TreeDocument,
  expectedRevision: string,
) => Promise<BuilderDraftResponse>;

export type ActivateBuilderDraft = MutateBuilderDraft;

export type SaveBuilderDraft = MutateBuilderDraft;

export type PublishBuilderDraft = (
  pageKey: string,
  expectedRevision: string,
  note?: string,
) => Promise<unknown>;

export type RestoreBuilderVersion = (
  pageKey: string,
  version: number,
  expectedRevision: string,
) => Promise<BuilderDraftResponse>;

function verified(
  response: BuilderDraftResponse,
  registry: ComponentRegistry,
): BuilderDraftSnapshot {
  if (
    response.mode !== 'tree' ||
    !response.tree ||
    !readTree(response.tree, registry).ok ||
    !/^(0|[1-9]\d*)$/.test(response.revision)
  )
    throw new Error('Invalid builder draft response');
  return { revision: response.revision, tree: response.tree };
}

export function readActiveBuilderDraft(
  pageKey: string,
  load: LoadBuilderDraft,
  registry: ComponentRegistry,
): Promise<DraftSnapshot> {
  return load(pageKey).then((response) =>
    response.mode === 'legacy' && response.tree === null && /^(0|[1-9]\d*)$/.test(response.revision)
      ? { revision: response.revision, tree: null }
      : verified(response, registry),
  );
}

export function activateBuilderDraft(
  pageKey: string,
  tree: TreeDocument,
  expectedRevision: string,
  activate: ActivateBuilderDraft,
  registry: ComponentRegistry,
): Promise<BuilderDraftSnapshot> {
  return activate(pageKey, tree, expectedRevision).then((response) =>
    verified(response, registry),
  );
}

export function saveBuilderDraft(
  pageKey: string,
  tree: TreeDocument,
  expectedRevision: string,
  save: SaveBuilderDraft,
  registry: ComponentRegistry,
): Promise<BuilderDraftSnapshot> {
  return save(pageKey, tree, expectedRevision).then((response) => verified(response, registry));
}

export async function publishBuilderDraft(
  pageKey: string,
  expectedRevision: string,
  publish: PublishBuilderDraft,
  note?: string,
): Promise<unknown> {
  return publish(pageKey, expectedRevision, note);
}

export async function restoreBuilderVersion(
  pageKey: string,
  version: number,
  expectedRevision: string,
  restore: RestoreBuilderVersion,
): Promise<BuilderDraftResponse> {
  return restore(pageKey, version, expectedRevision);
}