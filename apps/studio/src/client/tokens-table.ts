/**
 * Theme tokens read screen (S4 P13a; WF-4.1 shared and WF-4.2 project override). Pure markup: no next/*,
 * no hooks, and no import of the ./release entry (it uses node:crypto and is server only). The server
 * builds every string (src/server/tokens/tokens-screen.ts), so this file only lays them out and escapes
 * them as text. Read only: no input, save, import, reset or publish here (P16 onward).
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
  /** Notice for a layer with no values, or null when the layer has values. */
  noChanges: string | null;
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
const HEAD_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top' } as const;
const CELL_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', overflowWrap: 'break-word' } as const;
const NAME_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', whiteSpace: 'nowrap' } as const;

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

/**
 * The tokens screen body: heading, scope tabs, group chips, the no-changes notice when the layer has
 * no values, and the table for one group. The shell provides the main landmark.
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
      'Read only. Shared values apply to every project. A project tab shows that project merged with the shared values.',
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
