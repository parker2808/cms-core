import { useEffect, type KeyboardEvent, type ReactNode } from 'react';

import { useBuilderUi } from '../context/builder-context';
import { ShellCanvasNode } from './shell-canvas';
import { ShellComponentsPanel, ShellLayersPanel, ShellPropertiesPanel } from './shell-panels';
import type { ShellState } from './use-shell-state';
import { compactWorkspace } from './viewport';

function panelFor(shell: ShellState, name: 'components' | 'layers' | 'properties'): ReactNode {
  if (name === 'components') return <ShellComponentsPanel shell={shell} />;
  if (name === 'properties') return <ShellPropertiesPanel shell={shell} />;
  return <ShellLayersPanel shell={shell} />;
}

export function BuilderShellView({ shell }: { shell: ShellState }) {
  const { Sheet, SheetContent, Button } = useBuilderUi();
  const {
    t,
    locale,
    theme,
    brand,
    setBrand,
    device,
    viewport,
    compact,
    pageKey,
    document,
    selectedId,
    canEdit,
    visibleSheet,
    propertiesKitOpen,
    announcement,
    confirmDelete,
    closeSheet,
    closeConfirmation,
    openSheet,
    openDeleteConfirm,
    apply,
    duplicate,
    selectedPath,
    renderProperties,
    status,
    historyControls,
    versionControls,
    versionPending,
    triggerRef,
    inspectorRef,
    propertiesTriggerRef,
    sheetRef,
    confirmRef,
    deleteTriggerRef,
    treeRef,
    canvasRef,
    inspectorFocusedRef,
    setAnnouncement,
  } = shell;

  const propertiesTitle = t('properties.title');
  const statusText = status ?? t('shell.unsaved');

  function trapSheetTab(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab') return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]',
      ),
    );
    const first = items[0];
    const last = items.at(-1);
    if (event.shiftKey && globalThis.document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && globalThis.document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  useEffect(() => {
    if (!propertiesKitOpen) return;
    const dialog = globalThis.document.querySelector<HTMLDialogElement>(
      `dialog[aria-label="${propertiesTitle}"]`,
    );
    const cancel = dialog?.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('shell.cancel')}"]`,
    );
    cancel?.focus();
  }, [propertiesKitOpen, propertiesTitle, t]);

  return (
    <section
      className="cms-builder-root cms-builder-shell"
      data-theme={theme}
      data-brand={brand}
      aria-label={t('shell.title')}
    >
      <header className="cms-builder-shell-header" inert={!!visibleSheet || confirmDelete}>
        <div>
          <p className="cms-builder-shell-eyebrow">
            {t('shell.draft')} · {pageKey}
          </p>
          <h1>{t('shell.title')}</h1>
        </div>
        <div className="cms-builder-shell-header-actions">
          {!renderProperties && (
            <button
              type="button"
              className="cms-builder-shell-properties-trigger"
              onClick={(event) => openSheet('properties', event.currentTarget)}
            >
              {propertiesTitle}
            </button>
          )}
          <button
            type="button"
            className="cms-builder-shell-brand-button"
            aria-label={`${brand === 'neutral' ? t('shell.coreBrand') : 'lil.p'} · ${t('shell.switchBrand')}`}
            onClick={() => setBrand(brand === 'neutral' ? 'lilp' : 'neutral')}
          >
            {brand === 'neutral' ? t('shell.coreBrand') : 'lil.p'}
          </button>
          {historyControls}
          <span className="cms-builder-shell-status" aria-live="polite">
            {statusText}
          </span>
          {versionControls ?? (
            <>
              <button type="button" disabled title={t('shell.publishHint')} aria-describedby="builder-publish-reason">
                {t('shell.publishDisabled')}
              </button>
              <span id="builder-publish-reason" className="cms-builder-shell-publish-reason">
                {t('shell.publishHint')}
              </span>
            </>
          )}
        </div>
      </header>

      <div
        className={`cms-builder-shell-workspace ${renderProperties ? 'cms-builder-shell-with-inspector' : ''}`}
        inert={!!visibleSheet || confirmDelete || versionPending || propertiesKitOpen}
      >
        <aside className="cms-builder-shell-sidebar" aria-label={t('shell.components')}>
          <h2>{t('shell.components')}</h2>
          <ShellComponentsPanel shell={shell} />
        </aside>
        <aside
          className="cms-builder-shell-sidebar cms-builder-shell-layers-sidebar"
          aria-label={t('shell.layers')}
        >
          <h2>{t('shell.layers')}</h2>
          <ShellLayersPanel shell={shell} />
        </aside>
        <section
          className="cms-builder-shell-canvas-area"
          aria-label={t('shell.canvas')}
          ref={canvasRef}
        >
          <div className="cms-builder-shell-canvas-toolbar">
            <span>
              {t('shell.canvas')} · {document.root.sections.length}{' '}
              {t('palette.section').toLowerCase()}
              {device === 'tablet' && viewport === 'tablet' ? ' · 768 px / 84%' : ''}
            </span>
            <div role="group" aria-label={t('shell.previewWidth')}>
              {(['mobile', 'tablet', 'desktop'] as const).map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={device === value}
                  onClick={() => shell.setChosenDevice(value)}
                >
                  {value === 'mobile' ? '390' : value === 'tablet' ? '768' : '1440'} px
                </button>
              ))}
            </div>
          </div>
          <div className="cms-builder-shell-canvas-scroll">
            <div
              className="cms-builder-shell-page-frame"
              data-device={device}
              style={{ width: device === 'mobile' ? 390 : device === 'tablet' ? 768 : 1440 }}
            >
              <ShellCanvasNode shell={shell} node={document.root} />
            </div>
          </div>
        </section>
        {!compact && renderProperties && (
          <aside
            data-builder-properties
            className="cms-builder-shell-sidebar cms-builder-shell-inspector"
            aria-label={propertiesTitle}
            ref={inspectorRef}
            tabIndex={-1}
            onFocusCapture={() => {
              inspectorFocusedRef.current = true;
            }}
            onBlurCapture={(event) => {
              if (
                !compactWorkspace() &&
                event.relatedTarget &&
                !event.currentTarget.contains(event.relatedTarget as Node)
              ) {
                inspectorFocusedRef.current = false;
              }
            }}
          >
            <h2>{propertiesTitle}</h2>
            <ShellPropertiesPanel shell={shell} />
          </aside>
        )}
      </div>

      <div
        className="cms-builder-shell-selection-strip"
        inert={!!visibleSheet || confirmDelete || propertiesKitOpen}
        aria-label={t('shell.selected')}
      >
        <span className="cms-builder-shell-selection-path">{selectedPath.join(' / ')}</span>
        {canEdit && selectedId !== 'page' && (
          <>
            <button
              type="button"
              onClick={() => duplicate(selectedId)}
              aria-label={`${t('shell.duplicate')} ${selectedPath.at(-1)}`}
            >
              ⧉
            </button>
            <button
              type="button"
              onClick={() => apply({ type: 'reorder', id: selectedId, direction: -1 })}
              aria-label={`${t('shell.move')} ↑`}
            >
              ↑
            </button>
            <button
              type="button"
              onClick={() => apply({ type: 'reorder', id: selectedId, direction: 1 })}
              aria-label={`${t('shell.move')} ↓`}
            >
              ↓
            </button>
            <button
              type="button"
              onClick={(event) => openDeleteConfirm(selectedId, event.currentTarget)}
              aria-label={`${t('shell.remove')} ${selectedPath.at(-1)}`}
            >
              ×
            </button>
          </>
        )}
        <button
          type="button"
          onClick={(event) => {
            if (compact || !renderProperties) openSheet('properties', event.currentTarget);
            else
              globalThis.document.querySelector<HTMLElement>('[data-builder-properties] button')?.focus();
          }}
          aria-label={propertiesTitle}
        >
          ↗
        </button>
      </div>

      <nav
        className="cms-builder-shell-mobile-bar"
        aria-label={t('shell.title')}
        inert={!!visibleSheet || confirmDelete}
      >
        {(['components', 'layers', 'properties'] as const).map((name) => (
          <button
            key={name}
            type="button"
            aria-expanded={visibleSheet === name || (name === 'properties' && propertiesKitOpen)}
            ref={name === 'properties' ? propertiesTriggerRef : undefined}
            onClick={(event) => openSheet(name, event.currentTarget)}
          >
            {name === 'properties'
              ? propertiesTitle
              : name === 'layers'
                ? t('shell.layers')
                : t('shell.components')}
          </button>
        ))}
      </nav>

      {visibleSheet && (
        <div
          className="cms-builder-shell-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeSheet();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={visibleSheet === 'properties' ? propertiesTitle : t(`shell.${visibleSheet}` as 'shell.components')}
            className="cms-builder-shell-sheet-panel"
            ref={sheetRef}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeSheet();
              }
              if (event.key === 'Tab') {
                const items = Array.from(
                  sheetRef.current?.querySelectorAll<HTMLElement>(
                    'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]',
                  ) ?? [],
                );
                const first = items[0];
                const last = items.at(-1);
                if (event.shiftKey && globalThis.document.activeElement === first) {
                  event.preventDefault();
                  last?.focus();
                } else if (!event.shiftKey && globalThis.document.activeElement === last) {
                  event.preventDefault();
                  first?.focus();
                }
              }
            }}
          >
            <div className="cms-builder-shell-sheet-title-row">
              <div className="cms-builder-shell-sheet-heading">
                <h2>
                  {visibleSheet === 'properties' ? propertiesTitle : t(`shell.${visibleSheet}` as 'shell.components')}
                </h2>
                <span className="cms-builder-shell-sheet-status" role="status" aria-live="polite">
                  {statusText}
                </span>
              </div>
              <button type="button" onClick={closeSheet} aria-label={t('shell.cancel')}>
                ×
              </button>
            </div>
            {panelFor(shell, visibleSheet)}
          </div>
        </div>
      )}

      {renderProperties && (
        <Sheet open={propertiesKitOpen} onOpenChange={(open) => !open && closeSheet()}>
          <SheetContent
            aria-label={propertiesTitle}
            className="cms-builder-shell-sheet-kit"
            onKeyDownCapture={trapSheetTab}
          >
            <div className="cms-builder-shell-sheet-title-row">
              <div className="cms-builder-shell-sheet-heading">
                <h2>{propertiesTitle}</h2>
                <span className="cms-builder-shell-sheet-status" role="status" aria-live="polite">
                  {statusText}
                </span>
              </div>
              <Button type="button" variant="ghost" aria-label={t('shell.cancel')} onClick={closeSheet}>
                {t('shell.cancel')}
              </Button>
            </div>
            <ShellPropertiesPanel shell={shell} />
          </SheetContent>
        </Sheet>
      )}

      {confirmDelete && (
        <div className="cms-builder-shell-backdrop">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label={t('shell.confirm')}
            className="cms-builder-shell-confirm"
            ref={confirmRef}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeConfirmation();
              }
              if (event.key === 'Tab') {
                const buttons = confirmRef.current?.querySelectorAll<HTMLButtonElement>('button');
                if (buttons && event.shiftKey && globalThis.document.activeElement === buttons[0]) {
                  event.preventDefault();
                  buttons[1]?.focus();
                } else if (
                  buttons &&
                  !event.shiftKey &&
                  globalThis.document.activeElement === buttons[1]
                ) {
                  event.preventDefault();
                  buttons[0]?.focus();
                }
              }
            }}
          >
            <h2>{t('shell.confirm')}</h2>
            <div>
              <button type="button" autoFocus onClick={() => closeConfirmation()}>
                {t('shell.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const wasInTree = !!deleteTriggerRef.current?.closest('[role="tree"]');
                  const result = apply({
                    type: 'remove',
                    id: shell.deleteTargetRef.current ?? selectedId,
                  });
                  closeConfirmation(!result.ok);
                  if (result.ok) {
                    setAnnouncement(t('shell.removed'));
                    requestAnimationFrame(() => {
                      const selector = wasInTree
                        ? treeRef.current?.querySelector<HTMLElement>(
                            `[data-tree-id="${result.selectedId}"]`,
                          )
                        : canvasRef.current?.querySelector<HTMLElement>(
                            `[data-canvas-id="${result.selectedId}"]`,
                          );
                      selector?.focus();
                    });
                  }
                }}
              >
                {t('shell.remove')}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="cms-builder-shell-sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
    </section>
  );
}