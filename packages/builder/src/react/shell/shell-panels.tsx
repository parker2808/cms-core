import type { PaletteKind } from '@parker2808/cms-builder/core';
import { children, findNode } from '@parker2808/cms-builder/core';
import type { CSSProperties, ReactNode } from 'react';

import type { ShellState } from './use-shell-state';

function tileIcon(kind: string) {
  if (kind === 'section') return '▣';
  if (kind === 'row') return '▥';
  if (kind === 'grid') return '▦';
  if (kind === 'heading') return 'H';
  if (kind === 'paragraph') return '≡';
  if (kind === 'image') return '▧';
  if (kind === 'button') return '▭';
  if (kind === 'divider') return '\u2014';
  return '↕';
}

export function ShellComponentsPanel({ shell }: { shell: ShellState }): ReactNode {
  const {
    t,
    locale,
    query,
    setQuery,
    document,
    kinds,
    kindLabel,
    locations,
    add,
    canEdit,
    setAnnouncement,
  } = shell;
  return (
    <div className="cms-builder-shell-panel-body">
      <label className="cms-builder-shell-field">
        {t('shell.search')}
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('shell.search')}
        />
      </label>
      {(['layout', 'content'] as const).map((group) => (
        <section
          key={group}
          aria-label={group === 'layout' ? t('shell.layoutGroup') : t('shell.contentGroup')}
        >
          <h3>{group === 'layout' ? t('shell.layoutGroup') : t('shell.contentGroup')}</h3>
          <div className="cms-builder-shell-palette">
            {kinds
              .filter(
                (kind) =>
                  (group === 'layout'
                    ? ['section', 'row', 'grid'].includes(kind)
                    : !['section', 'row', 'grid'].includes(kind)) &&
                  kindLabel(kind)
                    .toLocaleLowerCase(locale)
                    .includes(query.toLocaleLowerCase(locale)),
              )
              .map((kind) => {
                const slotAvailable = locations(kind).length > 0;
                const available = canEdit && slotAvailable;
                const reason = !canEdit
                  ? t('shell.readOnly')
                  : document.root.sections.length
                    ? t('shell.invalid')
                    : t('shell.addSectionFirst');
                return (
                  <button
                    key={kind}
                    type="button"
                    draggable={available}
                    onDragStart={(event) => {
                      if (!available) {
                        event.preventDefault();
                        return;
                      }
                      event.dataTransfer.setData('text/plain', `palette:${kind}`);
                      event.dataTransfer.effectAllowed = 'copy';
                    }}
                    aria-disabled={!available}
                    title={available ? undefined : reason}
                    onClick={() => {
                      if (available) add(kind as PaletteKind);
                      else setAnnouncement(reason);
                    }}
                  >
                    <span className="cms-builder-shell-tile-icon" aria-hidden="true">
                      {tileIcon(kind)}
                    </span>
                    <span>{kindLabel(kind)}</span>
                    {!available && <small>{reason}</small>}
                  </button>
                );
              })}
          </div>
        </section>
      ))}
    </div>
  );
}

export function ShellPropertiesPanel({ shell }: { shell: ShellState }): ReactNode {
  const { t, document, selectedId, labelFor, renderProperties, onDispatch } = shell;
  if (!renderProperties) return null;
  return (
    <div className="cms-builder-shell-panel-body">
      <p className="cms-builder-shell-eyebrow">{t('shell.selected')}</p>
      <h3>{labelFor(findNode(document, selectedId) ?? document.root)}</h3>
      <p className="cms-builder-shell-hint">{t('shell.publishHint')}</p>
      {renderProperties({ state: { document, selectedId }, onDispatch })}
    </div>
  );
}

export function ShellLayersPanel({ shell }: { shell: ShellState }): ReactNode {
  const {
    t,
    pickup,
    pageKey,
    selectedId,
    focusId,
    expanded,
    visibleItems,
    labelFor,
    destinationName,
    keyTree,
    treeRef,
    apply,
    dropOn,
    canEdit,
    setFocusId,
  } = shell;
  return (
    <div className="cms-builder-shell-panel-body">
      <p className="cms-builder-shell-hint">
        {pickup ? t('shell.picked') : t('shell.layersHint')}
      </p>
      <div
        role="tree"
        aria-label={t('shell.layers')}
        ref={treeRef}
        onKeyDown={(event) => {
          const target = (event.target as HTMLElement).closest<HTMLElement>('[data-tree-id]');
          if (target) keyTree(event, target.dataset.treeId!);
        }}
      >
        {visibleItems().map((item) => (
          <div
            key={item.id}
            role="treeitem"
            data-tree-id={item.id}
            tabIndex={item.id === focusId ? 0 : -1}
            aria-level={item.depth + 1}
            aria-selected={selectedId === item.id}
            aria-expanded={
              children(item.node).length ? expanded.has(item.id) : undefined
            }
            draggable={canEdit && item.id !== 'page'}
            onDragStart={(event) => event.dataTransfer.setData('text/plain', item.id)}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes('text/plain')) event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              dropOn(event.dataTransfer.getData('text/plain'), item.id);
            }}
            onClick={() => {
              apply({ type: 'select', id: item.id });
              setFocusId(item.id);
            }}
            className="cms-builder-shell-tree-item"
            style={{ '--depth': item.depth } as CSSProperties}
          >
            <span aria-hidden="true" className="cms-builder-shell-tree-guide">
              └
            </span>
            <span className="cms-builder-shell-tree-label">{labelFor(item.node)}</span>
            <small>{item.id === 'page' ? pageKey : item.id.slice(0, 6)}</small>
          </div>
        ))}
      </div>
      {pickup && (
        <p className="cms-builder-shell-target-hint">
          {t('shell.target')}: {destinationName(pickup.destinations[pickup.index]!)} ·{' '}
          {pickup.index + 1}/{pickup.destinations.length}
        </p>
      )}
    </div>
  );
}