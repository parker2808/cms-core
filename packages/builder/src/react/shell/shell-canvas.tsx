import { children } from '@parker2808/cms-builder/core';
import type { TreeNode } from '@parker2808/cms-core/tree';
import type { ReactNode } from 'react';

import type { ShellState } from './use-shell-state';

export function ShellCanvasNode({
  shell,
  node,
}: {
  shell: ShellState;
  node: TreeNode;
}): ReactNode {
  const {
    selectedId,
    t,
    labelFor,
    dropOn,
    apply,
    duplicate,
    canEdit,
    openSheet,
    openDeleteConfirm,
  } = shell;
  const selected = selectedId === node.id;

  return (
    <div
      key={node.id}
      className={`cms-builder-shell-node ${selected ? 'cms-builder-shell-selected' : ''}`}
      data-node-type={node.type}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('text/plain')) event.preventDefault();
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        dropOn(event.dataTransfer.getData('text/plain'), node.id);
      }}
    >
      <div
        className="cms-builder-shell-node-bar"
        draggable={canEdit && node.id !== 'page'}
        onDragStart={(event) => {
          event.stopPropagation();
          event.dataTransfer.setData('text/plain', node.id);
        }}
      >
        <button
          type="button"
          data-canvas-id={node.id}
          onClick={() => apply({ type: 'select', id: node.id })}
          aria-label={`${t('shell.select')} ${labelFor(node)}`}
        >
          {labelFor(node)}
        </button>
        {selected && canEdit && node.id !== 'page' && (
          <>
            <button
              type="button"
              onClick={() => duplicate(node.id)}
              aria-label={`${t('shell.duplicate')} ${labelFor(node)}`}
            >
              ⧉
            </button>
            <button
              type="button"
              onClick={() => apply({ type: 'reorder', id: node.id, direction: -1 })}
              aria-label={`${t('shell.move')} ↑`}
            >
              ↑
            </button>
            <button
              type="button"
              onClick={() => apply({ type: 'reorder', id: node.id, direction: 1 })}
              aria-label={`${t('shell.move')} ↓`}
            >
              ↓
            </button>
            <button
              type="button"
              onClick={(event) => openDeleteConfirm(node.id, event.currentTarget)}
              aria-label={`${t('shell.remove')} ${labelFor(node)}`}
            >
              ×
            </button>
          </>
        )}
      </div>
      {node.type === 'component' ? (
        <div className="cms-builder-shell-component-preview">
          {node.componentType === 'heading' ? (
            <h2>{String(node.responsive.base.text)}</h2>
          ) : node.componentType === 'paragraph' ? (
            <p>{String(node.responsive.base.text)}</p>
          ) : node.componentType === 'image' ? (
            <div className="cms-builder-shell-image-placeholder">
              ▧ {String(node.responsive.base.alt)}
            </div>
          ) : node.componentType === 'button' ? (
            <span className="cms-builder-shell-preview-button">{String(node.responsive.base.label)}</span>
          ) : node.componentType === 'divider' ? (
            <hr />
          ) : (
            <div className="cms-builder-shell-spacer-block" />
          )}
        </div>
      ) : (
        <div className="cms-builder-shell-children">
          {children(node).length ? (
            children(node).map((child) => (
              <ShellCanvasNode key={child.id} shell={shell} node={child} />
            ))
          ) : (
            <button
              type="button"
              className="cms-builder-shell-drop-target"
              onClick={(event) => openSheet('components', event.currentTarget)}
            >
              {node.type === 'page' ? t('shell.choose') : `${t('shell.insert')} ${t('shell.components')}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}