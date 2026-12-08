import { createContext, type ReactNode, use } from 'react';

export type ShellChromeOptions = {
  brandPreview?: boolean;
};

const ShellChromeContext = createContext<ShellChromeOptions>({ brandPreview: false });

export function ShellChromeProvider({
  value,
  children,
}: {
  value: ShellChromeOptions;
  children: ReactNode;
}) {
  return <ShellChromeContext value={value}>{children}</ShellChromeContext>;
}

export function useShellChromeOptions(): ShellChromeOptions {
  return use(ShellChromeContext);
}