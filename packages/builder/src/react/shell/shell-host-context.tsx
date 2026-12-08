import type { BuilderCommand, BuilderState } from '@parker2808/cms-builder/core';
import type { CompositionResult } from '@parker2808/cms-builder/core';
import { createContext, type ReactNode, use } from 'react';

export type BuilderMount = (props: {
  state: BuilderState;
  onDispatch: (command: BuilderCommand) => CompositionResult;
}) => ReactNode;

export type BuilderShellHostProps = {
  onDispatch: (command: BuilderCommand) => CompositionResult;
  renderProperties?: BuilderMount;
  status?: string;
  historyControls?: ReactNode;
  versionControls?: ReactNode;
  versionPending?: boolean;
};

const ShellHostContext = createContext<BuilderShellHostProps | null>(null);

export function BuilderShellHostProvider({
  value,
  children,
}: {
  value: BuilderShellHostProps;
  children: ReactNode;
}) {
  return <ShellHostContext value={value}>{children}</ShellHostContext>;
}

export function useBuilderShellHost(): BuilderShellHostProps {
  const value = use(ShellHostContext);
  if (!value) {
    throw new Error('Builder shell parts must render inside BuilderShell');
  }
  return value;
}