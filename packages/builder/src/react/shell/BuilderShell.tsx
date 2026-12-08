import type { BuilderState } from '@parker2808/cms-builder/core';
import type { CompositionResult } from '@parker2808/cms-builder/core';
import type { BlockCatalog } from '@parker2808/cms-builder/core';
import type { ComponentRegistry, DraftTransport } from '@parker2808/cms-core/tree';
import { createContext, type ReactNode, use, useMemo } from 'react';

import { createBlockMetaPort } from '../block-meta';
import { BuilderProvider } from '../context/builder-context';
import { createDefaultTranslate, defaultMessages } from '../messages/default-messages';
import type {
  BuilderHostPorts,
  BuilderLocale,
  BuilderMessages,
  BuilderPermissions,
  BuilderUiKit,
  RecoveryStorage,
} from '../ports';
import { defaultUiKit } from '../ui/default-ui-kit';
import { BuilderShellView } from './BuilderShellView';
import { builderNodeLabels } from './labels';
import { ShellCanvasNode } from './shell-canvas';
import { ShellChromeProvider } from './shell-chrome-context';
import {
  type BuilderMount,
  type BuilderShellHostProps,
  BuilderShellHostProvider,
} from './shell-host-context';
import { ShellComponentsPanel, ShellLayersPanel, ShellPropertiesPanel } from './shell-panels';
import type { ShellState } from './use-shell-state';
import { useShellState } from './use-shell-state';

const noopTransport: DraftTransport = {
  read: async () => ({ tree: null, revision: '0' }),
  save: async () => ({ tree: null, revision: '1' }),
};

const noopTree = {
  schemaVersion: 1 as const,
  root: { id: 'page', type: 'page' as const, responsive: { base: {} }, sections: [] },
};
const noopDraft = {
  load: async () => ({ mode: 'legacy' as const, revision: '0', tree: null }),
  activate: async () => ({ mode: 'tree' as const, revision: '1', tree: noopTree }),
  save: async () => ({ mode: 'tree' as const, revision: '1', tree: noopTree }),
  publish: async () => ({}),
  restore: async () => ({ mode: 'legacy' as const, revision: '0', tree: null }),
};

const defaultRecoveryStorage: RecoveryStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const defaultPermissions: BuilderPermissions = {
  canEdit: true,
  canPublish: true,
  canRestore: true,
};

const ShellInnerContext = createContext<ShellState | null>(null);

function useShellInner(): ShellState {
  const value = use(ShellInnerContext);
  if (!value) {
    throw new Error('BuilderShell compound parts must render inside BuilderShell.Root');
  }
  return value;
}

export type BuilderShellProps = {
  pageKey: string;
  state: BuilderState;
  locale?: BuilderLocale;
  componentLabels?: Record<string, string>;
  hostFieldLabels?: Record<string, string>;
  permissions?: BuilderPermissions;
  messageOverrides?: Partial<BuilderMessages>;
  ui?: BuilderUiKit;
  transport?: DraftTransport;
  recoveryStorage?: RecoveryStorage;
  listVersions?: BuilderHostPorts['listVersions'];
  catalog?: BlockCatalog;
  hostRegistry?: ComponentRegistry;
  /** When true, shows a host-labeled theme preview toggle (off by default). */
  brandPreview?: boolean;
} & BuilderShellHostProps;

const emptyCatalog: BlockCatalog = {
  hostComponentKinds: [],
  hostDefaults: () => undefined,
};

function BuilderShellProviders({
  pageKey,
  state,
  locale = 'en',
  componentLabels,
  hostFieldLabels,
  permissions = defaultPermissions,
  messageOverrides,
  ui = defaultUiKit,
  transport = noopTransport,
  recoveryStorage = defaultRecoveryStorage,
  listVersions,
  catalog = emptyCatalog,
  hostRegistry,
  brandPreview = false,
  children,
  ...host
}: BuilderShellProps & { children: ReactNode }) {
  const messageOverridesKey = messageOverrides ? JSON.stringify(messageOverrides) : '';
  const t = useMemo(
    () =>
      createDefaultTranslate({
        ...defaultMessages,
        ...(messageOverrides ?? {}),
      }),
    [messageOverridesKey],
  );
  const blockMeta = useMemo(
    () => createBlockMetaPort(catalog, { hostRegistry, componentLabels, hostFieldLabels }),
    [catalog, componentLabels, hostFieldLabels, hostRegistry],
  );
  const ports: BuilderHostPorts = useMemo(
    () => ({
      i18n: { locale, t },
      ui,
      blockMeta,
      permissions,
      draft: noopDraft,
      transport,
      recoveryStorage,
      listVersions,
    }),
    [blockMeta, listVersions, locale, permissions, recoveryStorage, t, transport, ui],
  );
  return (
    <BuilderProvider
      state={state}
      actions={{ onEdit: () => undefined }}
      meta={{ pageKey }}
      ports={ports}
    >
      <BuilderShellHostProvider value={host}>
        <ShellChromeProvider value={{ brandPreview }}>{children}</ShellChromeProvider>
      </BuilderShellHostProvider>
    </BuilderProvider>
  );
}

export function BuilderShellRoot({ children }: { children?: ReactNode }) {
  const shell = useShellState();
  return (
    <ShellInnerContext value={shell}>{children ?? <BuilderShellView shell={shell} />}</ShellInnerContext>
  );
}

export function BuilderShellPalette() {
  return <ShellComponentsPanel shell={useShellInner()} />;
}

export function BuilderShellLayers() {
  return <ShellLayersPanel shell={useShellInner()} />;
}

export function BuilderShellCanvas() {
  const shell = useShellInner();
  return <ShellCanvasNode shell={shell} node={shell.document.root} />;
}

export function BuilderShellInspector() {
  return <ShellPropertiesPanel shell={useShellInner()} />;
}

export function BuilderShellLayout() {
  return <BuilderShellView shell={useShellInner()} />;
}

export function BuilderShell({ children, ...props }: BuilderShellProps & { children?: ReactNode }) {
  return (
    <BuilderShellProviders {...props}>
      <BuilderShellRoot>{children}</BuilderShellRoot>
    </BuilderShellProviders>
  );
}

BuilderShell.Root = BuilderShellRoot;
BuilderShell.Layout = BuilderShellLayout;
BuilderShell.Palette = BuilderShellPalette;
BuilderShell.Layers = BuilderShellLayers;
BuilderShell.Canvas = BuilderShellCanvas;
BuilderShell.Inspector = BuilderShellInspector;

export { type BuilderMount,builderNodeLabels };
export type { CompositionResult };