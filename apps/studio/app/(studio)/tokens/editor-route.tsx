'use client';

import { useRouter } from 'next/navigation';
import { createElement, type ReactNode, useEffect, useState } from 'react';

import { type TokenEditorProps, TokensEditor } from '../../../src/client/tokens-editor.ts';
import {
  type ApplyPhase,
  applyPhaseAfter,
  buttonStyle,
  IMPORT_COPY,
  importBlockReason,
  importEditorState,
  TokensImportDialog,
} from '../../../src/client/tokens-import.ts';

/**
 * Client wrapper for the tokens editor (S4 P16a) and its CSS import (S4 P18). It binds router.refresh after a save, so the
 * read table and contrast above show the saved draft. The editor itself stays free of next/*, as member-status-action.tsx does.
 *
 * P18: the import control sits above the editor and is shown only when the layer is not locked. The apply outcome is the
 * phase state machine in tokens-import.ts (applyPhaseAfter). The editor stays mounted and is hidden while an apply runs and
 * until the page reads the imported revision (importEditorState), so its undo history survives a refused apply. It is
 * remounted (new key) only when the server draft has been read and nothing is unsaved, because a remount drops edits.
 */
export function TokensEditorRoute(props: Omit<TokenEditorProps, 'onSaved' | 'onDirtyChange'>): ReactNode {
  const router = useRouter();
  const [dirty, setDirty] = useState(false);
  const [phase, setPhase] = useState<ApplyPhase>({ kind: 'idle' });
  const [generation, setGeneration] = useState(0);
  const importable = props.locked === null;
  const state = importEditorState({ phase, propsRevision: props.revision, dirty });

  useEffect(() => {
    if (!state.remount) return;
    setGeneration((value) => value + 1);
    setPhase((prev) => applyPhaseAfter(prev, { type: 'remounted' }));
  }, [state.remount]);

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
        blockReason: importBlockReason({ dirty, phase }),
        onApplyStart: () => setPhase((prev) => applyPhaseAfter(prev, { type: 'start', baseRevision: props.revision })),
        onApplyRefused: () => setPhase((prev) => applyPhaseAfter(prev, { type: 'refused' })),
        onApplyUnknown: () => {
          setPhase((prev) => applyPhaseAfter(prev, { type: 'unknown' }));
          router.refresh();
        },
        onApplied: (revision: number) => {
          setPhase((prev) => applyPhaseAfter(prev, { type: 'applied', revision }));
          router.refresh();
        },
      }),
    );
  }
  if (phase.kind === 'applying') {
    children.push(createElement('p', { key: 'applying', role: 'status', 'aria-live': 'polite', style: { overflowWrap: 'anywhere' } }, IMPORT_COPY.editorHiddenApplying));
  } else if (phase.kind === 'applied' && state.hidden) {
    children.push(
      createElement(
        'div',
        { key: 'loading', role: 'status', 'aria-live': 'polite', style: { overflowWrap: 'anywhere' } },
        createElement('p', null, `Imported r${phase.revision}. ${IMPORT_COPY.editorHiddenLoading}`),
        createElement('button', { type: 'button', onClick: () => router.refresh(), style: buttonStyle(true) }, 'Load the saved draft'),
      ),
    );
  } else if (state.stale) {
    children.push(createElement('p', { key: 'stale', role: 'status', 'aria-live': 'polite', style: { overflowWrap: 'anywhere' } }, IMPORT_COPY.staleEdits));
  }
  children.push(
    createElement(
      'div',
      { key: 'editor', hidden: state.hidden, inert: state.hidden },
      createElement(TokensEditor, {
        key: `editor:${generation}`,
        ...props,
        onSaved: () => router.refresh(),
        onDirtyChange: setDirty,
      }),
    ),
  );
  return createElement('div', null, ...children);
}
