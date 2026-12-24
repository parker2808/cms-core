'use client';

import { useRouter } from 'next/navigation';
import { createElement, type ReactNode, useEffect, useState } from 'react';

import { type TokenEditorProps, TokensEditor } from '../../../src/client/tokens-editor.ts';
import { importEditorState, TokensImportDialog } from '../../../src/client/tokens-import.ts';

/**
 * Client wrapper for the tokens editor (S4 P16a) and its CSS import (S4 P18). It binds router.refresh after a save, so the
 * read table and contrast above show the saved draft. The editor itself stays free of next/*, as member-status-action.tsx does.
 *
 * P18: the import control sits above the editor and is shown only when the layer is not locked. The editor is hidden while
 * an apply is pending, and after a successful apply until the page reads the imported revision (importEditorState), so it
 * never shows the old draft. It is remounted (new key) only when no unsaved edits exist, because a remount drops them.
 */
export function TokensEditorRoute(props: Omit<TokenEditorProps, 'onSaved' | 'onDirtyChange'>): ReactNode {
  const router = useRouter();
  const [dirty, setDirty] = useState(false);
  const [applying, setApplying] = useState(false);
  const [pendingRevision, setPendingRevision] = useState<number | null>(null);
  const [generation, setGeneration] = useState(0);
  const importable = props.locked === null;
  const state = importEditorState({ applying, pendingRevision, propsRevision: props.revision, dirty });

  useEffect(() => {
    if (!state.remount) return;
    setPendingRevision(null);
    setGeneration((value) => value + 1);
  }, [state.remount]);

  const waiting = importable && !applying && pendingRevision !== null && state.mount === 'none';
  const children: ReactNode[] = [];
  if (importable) {
    children.push(
      createElement(TokensImportDialog, {
        key: 'import',
        scope: props.scope,
        scopeLabel: props.layerLabel,
        revision: props.revision,
        orphans: props.orphans,
        invalid: props.invalid,
        dirty,
        onApplying: setApplying,
        onApplied: (revision: number) => {
          setApplying(false);
          setPendingRevision(revision);
          router.refresh();
        },
        onUnknown: () => router.refresh(),
      }),
    );
  }
  if (applying) {
    children.push(createElement('p', { key: 'applying', role: 'status', 'aria-live': 'polite' }, 'Importing. The editor is hidden until the import finishes.'));
  } else if (waiting) {
    children.push(
      createElement(
        'div',
        { key: 'waiting', role: 'status', 'aria-live': 'polite' },
        createElement('p', null, `Imported r${pendingRevision}. The editor is hidden until the saved draft loads.`),
        createElement(
          'button',
          { type: 'button', onClick: () => router.refresh(), style: { minHeight: '44px', minWidth: '44px', padding: '0 16px' } },
          'Load the saved draft',
        ),
      ),
    );
  } else if (state.stale) {
    children.push(
      createElement(
        'p',
        { key: 'stale', role: 'status', 'aria-live': 'polite' },
        `The imported draft r${pendingRevision} is not shown yet, because you have unsaved edits. Save or discard them to load it.`,
      ),
    );
  }
  if (state.mount === 'editor') {
    children.push(
      createElement(TokensEditor, {
        key: `editor:${generation}`,
        ...props,
        onSaved: () => router.refresh(),
        onDirtyChange: setDirty,
      }),
    );
  }
  return createElement('div', null, ...children);
}
