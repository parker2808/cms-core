'use client';

import { useRouter } from 'next/navigation';
import { createElement, type ReactNode, useState } from 'react';

import { type TokenEditorProps, TokensEditor } from '../../../src/client/tokens-editor.ts';
import { TokensImportDialog } from '../../../src/client/tokens-import.ts';

/**
 * Client wrapper for the tokens editor (S4 P16a) and its CSS import (S4 P18). It binds router.refresh after a save, so the
 * read table and contrast above show the saved draft. The editor itself stays free of next/*, as member-status-action.tsx does.
 *
 * P18: the import control sits above the editor and is shown only when the layer is not locked. It is refused while the
 * editor has unsaved edits (the editor reports them through onDirtyChange). After an import the editor is remounted
 * (new key), so it starts from the imported draft: its state was read before the import, so it must not be kept.
 */
export function TokensEditorRoute(props: Omit<TokenEditorProps, 'onSaved' | 'onDirtyChange'>): ReactNode {
  const router = useRouter();
  const [dirty, setDirty] = useState(false);
  const [generation, setGeneration] = useState(0);
  const importable = props.locked === null;
  return createElement(
    'div',
    null,
    importable
      ? createElement(TokensImportDialog, {
          scope: props.scope,
          scopeLabel: props.layerLabel,
          revision: props.revision,
          orphans: props.orphans,
          invalid: props.invalid,
          dirty,
          onApplied: () => {
            setGeneration((value) => value + 1);
            router.refresh();
          },
        })
      : null,
    createElement(TokensEditor, {
      key: generation,
      ...props,
      onSaved: () => router.refresh(),
      onDirtyChange: setDirty,
    }),
  );
}
