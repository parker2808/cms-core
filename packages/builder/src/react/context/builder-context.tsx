import type { BuilderState } from '@parker2808/cms-builder/core';
import type { TreeOperation } from '@parker2808/cms-core/tree';
import { createContext, type ReactNode, use } from 'react';

import type { BuilderHostPorts } from '../ports';

export type PropertyDraft = {
  pending: Record<string, unknown>;
  inputs: Record<string, string>;
  errors: Record<string, boolean>;
};

export type BuilderActions = {
  onEdit: (operation: TreeOperation, typing?: boolean) => string | undefined;
  onEndTyping?: () => void;
};

export type BuilderMeta = {
  pageKey?: string;
  propertyDrafts?: Map<string, PropertyDraft>;
};

const StateContext = createContext<BuilderState | null>(null);
const ActionsContext = createContext<BuilderActions | null>(null);
const MetaContext = createContext<BuilderMeta | null>(null);
const PortsContext = createContext<BuilderHostPorts | null>(null);

function missing(name: string): never {
  throw new Error(`${name} must be used inside BuilderProvider`);
}

export function useBuilderState(): BuilderState {
  const value = use(StateContext);
  if (!value) missing('useBuilderState');
  return value;
}

export function useBuilderActions(): BuilderActions {
  const value = use(ActionsContext);
  if (!value) missing('useBuilderActions');
  return value;
}

export function useBuilderMeta(): BuilderMeta {
  return use(MetaContext) ?? {};
}

export function useBuilderPorts(): BuilderHostPorts {
  const value = use(PortsContext);
  if (!value) missing('useBuilderPorts');
  return value;
}

export function useBuilderI18n() {
  return useBuilderPorts().i18n;
}

export function useBuilderUi() {
  return useBuilderPorts().ui;
}

export function useBuilderBlockMeta() {
  return useBuilderPorts().blockMeta;
}

export function useBuilderPermissions() {
  return useBuilderPorts().permissions;
}

export type BuilderProviderProps = {
  state: BuilderState;
  actions: BuilderActions;
  meta?: BuilderMeta;
  ports: BuilderHostPorts;
  children: ReactNode;
};

export function BuilderProvider({ state, actions, meta, ports, children }: BuilderProviderProps) {
  return (
    <PortsContext value={ports}>
      <StateContext value={state}>
        <ActionsContext value={actions}>
          <MetaContext value={meta ?? null}>{children}</MetaContext>
        </ActionsContext>
      </StateContext>
    </PortsContext>
  );
}