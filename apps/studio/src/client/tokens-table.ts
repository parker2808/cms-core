/**
 * Theme tokens read screen (S4 P13a; WF-4.1 shared and WF-4.2 project override; P13b adds the lock reason,
 * the disabled Review and publish button with its written reason, and the orphan section). Pure markup: no next/*,
 * no hooks, and no import of the ./release entry (it uses node:crypto and is server only). The server
 * builds every string (src/server/tokens/tokens-screen.ts), so this file only lays them out and escapes
 * them as text. No input here: the editor (S4 P16a) is src/client/tokens-editor.ts, rendered below this table by the page.
 *
 * Status is text, never colour alone: the current tab and group are bold and underlined, a contrast
 * verdict names its ratio and verdict, a group with contrast issues carries a dot next to a written
 * count, and an overridden token is bold with its source written out.
 *
 * Width: a 430 px phone must not scroll the page. Long names in tabs and captions wrap inside their item;
 * token names never break mid-word (the framed table scrolls sideways instead).
 */

import { createElement, type ReactNode } from 'react';

export type TokenScopeTabView = { key: string; label: string; href: string; current: boolean };

export type TokenGroupChipView = {
  key: string;
  /** Group name and count, for example "Color (20)". */
  label: string;
  href: string;
  current: boolean;
  /** Written count of contrast issues, for example "2 contrast issues". Null when there are none. */
  contrastNote: string | null;
};

export type TokenRowView = {
  name: string;
  light: string;
  /** Formatted dark value, or "(uses light)" when no dark value exists at any layer. */
  dark: string;
  /** Where each mode's value comes from, as text. */
  source: string;
  /** One line per contrast check this token takes part in, or one line saying it takes none. */
  contrast: readonly string[];
  /** Project view: the override layer sets this token. Shown bold. */
  overridden: boolean;
  /** Project view: the shared layer's light value, as text, or "" when there is none. */
  sharedLight: string;
  /** Project view: the shared layer's dark value, as text, or "" when there is none. */
  sharedDark: string;
  /** Project view: "Same as shared" when the override changes nothing, else null. */
  sameAsShared: string | null;
};

export type TokensScreenView = {
  /** Table name, used as the caption and the region label, for example "Color tokens, Shared". */
  tableName: string;
  /** Notice for a layer with no values, or null when the layer has values. Never "No changes" for a layer with orphan or invalid values. */
  noChanges: string | null;
  /** Why this layer cannot be changed here, as text ("Locked. Needs owner permission."), or null. */
  lock: string | null;
  /** Written note beside the disabled Review and publish button: "owner only" or "arrives with publishing". */
  reviewNote: string;
  /** Stored names that are not in this package. Shown greyed under the table, never released. */
  orphanNames: readonly string[];
  tabs: readonly TokenScopeTabView[];
  /** Notice when the tab list is cut short, or null. */
  tabsNotice: string | null;
  groups: readonly TokenGroupChipView[];
  /** Project view adds a Shared comparison column. Shared view does not. */
  showShared: boolean;
  rows: readonly TokenRowView[];
};

const LINK_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: '44px',
  padding: '0 8px',
  minWidth: 0,
  maxWidth: '100%',
  overflowWrap: 'anywhere',
} as const;
const CURRENT_STYLE = { fontWeight: 700, textDecoration: 'underline', textUnderlineOffset: '4px' } as const;
const LIST_STYLE = {
  listStyle: 'none',
  margin: '0 0 12px',
  padding: 0,
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
} as const;
const ITEM_STYLE = { minWidth: 0, maxWidth: '100%' } as const;
const CHIP_STYLE = { ...LINK_STYLE, border: '1px solid currentColor', flexWrap: 'wrap', gap: '6px' } as const;
const CHIP_CURRENT_STYLE = { borderWidth: '2px' } as const;
const DOT_STYLE = {
  display: 'inline-block',
  width: '8px',
  height: '8px',
  borderRadius: '50%',
  background: 'currentColor',
  flexShrink: 0,
} as const;
const CAPTION_STYLE = { overflowWrap: 'anywhere', textAlign: 'left', padding: '0 0 8px' } as const;
// Review and publish: a native disabled button (44 px) with its written reason beside it.
const ACTION_ROW_STYLE = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', margin: '0 0 12px' } as const;
const BUTTON_STYLE = { minHeight: '44px', padding: '0 16px', maxWidth: '100%' } as const;
const NOTE_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: '44px',
  padding: '0 8px',
  border: '1px solid currentColor',
  maxWidth: '100%',
  overflowWrap: 'anywhere',
} as const;
const HEAD_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top' } as const;
const CELL_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', overflowWrap: 'break-word' } as const;
const NAME_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', whiteSpace: 'nowrap' } as const;
// Orphan names are greyed with the theme's muted colour and italic, so they do not rely on colour alone.
const ORPHAN_NAME_STYLE = { ...NAME_STYLE, fontStyle: 'italic', color: 'var(--builder-muted)' } as const;

function scopeNav(tabs: readonly TokenScopeTabView[], notice: string | null): ReactNode {
  return createElement(
    'div',
    null,
    createElement(
      'nav',
      { 'aria-label': 'Token scope' },
      createElement(
        'ul',
        { style: LIST_STYLE },
        ...tabs.map((tab) =>
          createElement(
            'li',
            { key: tab.key, style: ITEM_STYLE },
            createElement(
              'a',
              {
                href: tab.href,
                'aria-current': tab.current ? 'page' : undefined,
                style: tab.current ? { ...LINK_STYLE, ...CURRENT_STYLE } : LINK_STYLE,
              },
              tab.label,
            ),
          ),
        ),
      ),
    ),
    notice === null ? null : createElement('p', null, notice),
  );
}

function groupNav(groups: readonly TokenGroupChipView[]): ReactNode {
  return createElement(
    'nav',
    { 'aria-label': 'Token groups' },
    createElement(
      'ul',
      { style: LIST_STYLE },
      ...groups.map((chip) => {
        const style = chip.current ? { ...CHIP_STYLE, ...CURRENT_STYLE, ...CHIP_CURRENT_STYLE } : CHIP_STYLE;
        // The text reads "Color (20) 3 contrast issues". The dot is hidden from assistive technology,
        // and the space keeps the written text correct when the dot is removed.
        const note =
          chip.contrastNote === null
            ? []
            : [' ', createElement('span', { key: 'dot', 'aria-hidden': 'true', style: DOT_STYLE }), createElement('span', { key: 'note' }, chip.contrastNote)];
        return createElement(
          'li',
          { key: chip.key, style: ITEM_STYLE },
          createElement(
            'a',
            { href: chip.href, 'aria-current': chip.current ? 'true' : undefined, style },
            chip.label,
            ...note,
          ),
        );
      }),
    ),
  );
}

function tokenRow(row: TokenRowView, showShared: boolean): ReactNode {
  return createElement(
    'tr',
    { key: row.name },
    createElement('th', { scope: 'row', style: { ...NAME_STYLE, fontWeight: row.overridden ? 700 : 400 } }, row.name),
    ...(showShared
      ? [
          createElement(
            'td',
            { key: 'shared', style: CELL_STYLE },
            // Each value names its mode, so a screen reader and a sighted reader can tell light from dark.
            row.sharedLight === '' ? null : createElement('div', null, `Light: ${row.sharedLight}`),
            row.sharedDark === '' ? null : createElement('div', null, `Dark: ${row.sharedDark}`),
            row.sameAsShared === null ? null : createElement('div', null, row.sameAsShared),
          ),
        ]
      : []),
    createElement('td', { key: 'light', style: CELL_STYLE }, row.light),
    createElement('td', { key: 'dark', style: CELL_STYLE }, row.dark),
    createElement('td', { key: 'source', style: CELL_STYLE }, row.source),
    createElement(
      'td',
      { key: 'contrast', style: CELL_STYLE },
      ...row.contrast.map((line, index) => createElement('div', { key: index }, line)),
    ),
  );
}

/** Orphan names: stored names this package does not have. Greyed, italic and labelled "Not released". */
function orphanSection(names: readonly string[]): ReactNode {
  if (names.length === 0) return null;
  return createElement(
    'section',
    { 'aria-labelledby': 'orphan-heading' },
    createElement('h2', { id: 'orphan-heading' }, 'Orphan tokens'),
    createElement('p', null, 'These stored names are not in this package. They are not released.'),
    createElement(
      'div',
      { className: 'studio-table-frame', role: 'region', tabIndex: 0, 'aria-label': 'Orphan tokens' },
      createElement(
        'table',
        null,
        createElement('caption', { style: CAPTION_STYLE }, 'Orphan tokens'),
        createElement(
          'thead',
          null,
          createElement(
            'tr',
            null,
            createElement('th', { scope: 'col', style: HEAD_STYLE }, 'Token'),
            createElement('th', { scope: 'col', style: HEAD_STYLE }, 'Status'),
          ),
        ),
        createElement(
          'tbody',
          null,
          ...names.map((name) =>
            createElement(
              'tr',
              { key: name },
              createElement('th', { scope: 'row', style: ORPHAN_NAME_STYLE }, name),
              createElement('td', { style: CELL_STYLE }, 'Not released. Not in this package.'),
            ),
          ),
        ),
      ),
    ),
  );
}

/**
 * The tokens screen body: heading, the lock reason as text, the disabled Review and publish button with
 * its written reason, scope tabs, group chips, the no-changes notice when the layer has no values, the
 * table for one group, and the orphan section. The shell provides the main landmark.
 */
export function TokensScreen({ view }: { view: TokensScreenView }): ReactNode {
  const headers = ['Token', ...(view.showShared ? ['Shared'] : []), 'Light', 'Dark', 'Source', 'Contrast'];
  return createElement(
    'div',
    null,
    createElement('h1', null, 'Theme tokens'),
    createElement(
      'p',
      null,
      'Shared values apply to every project. A project tab shows that project merged with the shared values. The table shows the result; the editor below changes the layer you are viewing.',
    ),
    view.lock === null ? null : createElement('p', { role: 'status' }, view.lock),
    createElement(
      'div',
      { style: ACTION_ROW_STYLE },
      createElement(
        'button',
        { type: 'button', disabled: true, 'aria-describedby': 'review-note', style: BUTTON_STYLE },
        'Review & publish',
      ),
      createElement('span', { id: 'review-note', style: NOTE_STYLE }, view.reviewNote),
    ),
    scopeNav(view.tabs, view.tabsNotice),
    groupNav(view.groups),
    view.noChanges === null ? null : createElement('p', { role: 'status' }, view.noChanges),
    createElement(
      'div',
      { className: 'studio-table-frame', role: 'region', tabIndex: 0, 'aria-label': view.tableName },
      createElement(
        'table',
        null,
        createElement('caption', { style: CAPTION_STYLE }, view.tableName),
        createElement(
          'thead',
          null,
          createElement(
            'tr',
            null,
            ...headers.map((header) => createElement('th', { key: header, scope: 'col', style: HEAD_STYLE }, header)),
          ),
        ),
        createElement('tbody', null, ...view.rows.map((row) => tokenRow(row, view.showShared))),
      ),
    ),
    orphanSection(view.orphanNames),
  );
}

/** Shown to a signed-in member with no project assignment at /tokens with no scope. No token data is read. */
export function NoAssignmentPanel(): ReactNode {
  return createElement(
    'div',
    null,
    createElement('h1', null, 'Theme tokens'),
    createElement('h2', null, 'No project assigned'),
    createElement(
      'p',
      { role: 'status' },
      'You are not assigned to a project, so there are no token values to show. Ask the workspace owner for access.',
    ),
    createElement('p', null, createElement('a', { href: '/', style: LINK_STYLE }, 'Back to Studio home')),
  );
}
