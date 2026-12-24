'use client';

import { useRouter } from 'next/navigation';

import { type TokenEditorProps, TokensEditor } from '../../../src/client/tokens-editor.ts';

/**
 * Client wrapper for the tokens editor (S4 P16a). It binds router.refresh after a save, so the read table
 * and contrast above show the saved draft. The editor itself stays free of next/*, as member-status-action.tsx does.
 */
export function TokensEditorRoute(props: Omit<TokenEditorProps, 'onSaved'>) {
  const router = useRouter();
  return <TokensEditor {...props} onSaved={() => router.refresh()} />;
}
