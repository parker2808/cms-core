/**
 * Theme tokens read screen (S4 P13a; WF-4.1 shared and WF-4.2 project override). Pure markup: no next/*,
 * no hooks, and no import of the ./release entry (it uses node:crypto and is server only). The server
 * builds every string (src/server/tokens/tokens-screen.ts), so this file only lays them out and escapes
 * them as text. Read only: no input, save, import, reset or publish here (P16 onward).
 *
 * Status is text, never colour alone: a contrast verdict names its ratio and its verdict, and a group
 * with contrast issues carries a dot next to a written count.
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
  rows: readonly TokenRowView[];
};

const LINK_STYLE = { display: 'inline-flex', alignItems: 'center', minHeight: '44px', padding: '0 8px' } as const;
const LIST_STYLE = { listStyle: 'none', margin: '0 0 12px', padding: 0, display: 'flex', flexWrap: 'wrap', gap: '8px' } as const;
const CHIP_STYLE = { ...LINK_STYLE, border: '1px solid currentColor' } as const;
const DOT_STYLE = {
  display: 'inline-block',
  width: '8px',
  height: '8px',
  borderRadius: '50%',
  background: 'currentColor',
  marginRight: '4px',
} as const;
const CELL_STYLE = { overflowWrap: 'anywhere' } as const;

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
            { key: tab.key },
            createElement(
              'a',
              { href: tab.href, 'aria-current': tab.current ? 'page' : undefined, style: LINK_STYLE },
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
      ...groups.map((chip) =>
        createElement(
          'li',
          { key: chip.key },
          createElement(
            'a',
            { href: chip.href, 'aria-current': chip.current ? 'true' : undefined, style: CHIP_STYLE },
            chip.label,
            chip.contrastNote === null
              ? null
              : [
                  createElement('span', { key: 'dot', 'aria-hidden': 'true', style: DOT_STYLE }),
                  createElement('span', { key: 'note' }, chip.contrastNote),
                ],
          ),
        ),
      ),
    ),
  );
}

function tokenRow(row: TokenRowView): ReactNode {
  return createElement(
    'tr',
    { key: row.name },
    createElement('th', { scope: 'row', style: CELL_STYLE }, row.name),
    createElement('td', { style: CELL_STYLE }, row.light),
    createElement('td', { style: CELL_STYLE }, row.dark),
    createElement('td', { style: CELL_STYLE }, row.source),
    createElement(
      'td',
      { style: CELL_STYLE },
      ...row.contrast.map((line, index) => createElement('div', { key: index }, line)),
    ),
  );
}

/**
 * The tokens screen body: heading, scope tabs, group chips, the no-changes notice when the layer has
 * no values, and the table for one group. The shell provides the main landmark.
 */
export function TokensScreen({ view }: { view: TokensScreenView }): ReactNode {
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
        createElement('caption', null, view.tableName),
        createElement(
          'thead',
          null,
          createElement(
            'tr',
            null,
            createElement('th', { scope: 'col' }, 'Token'),
            createElement('th', { scope: 'col' }, 'Light'),
            createElement('th', { scope: 'col' }, 'Dark'),
            createElement('th', { scope: 'col' }, 'Source'),
            createElement('th', { scope: 'col' }, 'Contrast'),
          ),
        ),
        createElement('tbody', null, ...view.rows.map(tokenRow)),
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
