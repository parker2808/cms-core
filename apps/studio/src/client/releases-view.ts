'use client';

/**
 * Release history screen (S5 U3; WF-8.2 read and compare). The list, one release and a comparison of two releases,
 * all read only. Owners and assigned members see it; unassigned members get the not-available state. No next/* and
 * no import of the ./release entry. The server builds every string (src/server/releases/releases-screen.ts), so this
 * file only lays them out and renders them as text.
 *
 * Navigation is plain links and GET forms, so every control works without script. Both selects of a comparison are
 * required. The heading takes focus when the view changes (focusKey), so a screen reader announces the new view. Each
 * table sits in its own scrolling frame, reachable from the keyboard, so the page itself never scrolls sideways at
 * 430 px. Status is text, never colour alone. The client module exports only components (the server pages import them).
 */

import { createElement, type ReactNode, useEffect, useRef } from 'react';

import { OwnerReleaseActions } from './release-action-dialogs.ts';
import type { OwnerActionsView } from './release-actions.ts';

export type ReleasesOptionView = { value: string; label: string };

/**
 * The releases a comparison can pick from. `note` says which releases are listed, always. When `unavailableText` is
 * set, no pair can be chosen and the form is replaced by that text; otherwise the form offers `options`.
 */
export type ReleaseCompareChoicesView = {
  options: readonly ReleasesOptionView[];
  note: string;
  unavailableText: string | null;
};

export type ReleaseListRowView = {
  /** "r12". */
  label: string;
  /** The created time as text, in ICT. */
  when: string;
  /** The created time as an ISO string, for the time element. */
  whenIso: string;
  /** "1 item" or "N items". */
  items: string;
  /** Channels pointing at this release, as text: "lil-p production (latest)", or "None". */
  channels: string;
  /** Owner only: the notes as text, or null when there are none. */
  notes: string | null;
  openHref: string;
};

export type ReleasesListView = {
  kind: 'list';
  /** Changes when the view changes, so the heading takes focus again. */
  focusKey: string;
  owner: boolean;
  rows: readonly ReleaseListRowView[];
  /** Shown instead of the table when there are no releases on the page. */
  emptyText: string | null;
  olderHref: string | null;
  newestHref: string | null;
  /** The releases the compare form on this page offers. */
  compare: ReleaseCompareChoicesView;
};

export type ReleaseDetailView = {
  kind: 'detail';
  focusKey: string;
  /** "Release r12". */
  heading: string;
  owner: boolean;
  when: string;
  whenIso: string;
  /** Label and value pairs shown as chips: items, size, min package, and the checksum for the owner. */
  chips: readonly { label: string; value: string }[];
  channels: string;
  notes: string | null;
  items: readonly { item: string; scope: string; values: string }[];
  itemsEmptyText: string | null;
  /** The id of this release (sent with the compare form). */
  release: string;
  compare: ReleaseCompareChoicesView;
  /** Shown above the compare form when a compare key was sent with nothing chosen, or null. */
  compareNotice: string | null;
  /** Owner only (S5 U4): the rollback and restore controls, or null for everyone else. */
  actions?: OwnerActionsView | null;
  backHref: string;
};

export type ReleaseCompareRowView = {
  item: string;
  scope: string;
  token: string;
  mode: string;
  before: string;
  after: string;
};

export type ReleaseCompareView = {
  kind: 'compare';
  focusKey: string;
  heading: string;
  summary: string;
  /** Column labels: the older and the newer release, for example "r11" and "r12". */
  beforeLabel: string;
  afterLabel: string;
  rows: readonly ReleaseCompareRowView[];
  emptyText: string | null;
  compare: ReleaseCompareChoicesView;
  from: string;
  to: string;
  backHref: string;
};

export type ReleasesMessageView = {
  kind: 'not-found' | 'not-available';
  focusKey: string;
  message: string;
  backHref: string;
};

export type ReleasesScreenView = ReleasesListView | ReleaseDetailView | ReleaseCompareView | ReleasesMessageView;

const LINK_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: '44px',
  padding: '0 8px',
  minWidth: 0,
  maxWidth: '100%',
  overflowWrap: 'anywhere',
} as const;
const SECTION_STYLE = { margin: '0 0 24px', minWidth: 0 } as const;
const CAPTION_STYLE = { overflowWrap: 'anywhere', textAlign: 'left', padding: '0 0 8px' } as const;
const HEAD_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top' } as const;
const CELL_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', overflowWrap: 'break-word' } as const;
const NOTE_STYLE = { overflowWrap: 'anywhere' } as const;
const CHIPS_STYLE = { display: 'flex', flexWrap: 'wrap', gap: '8px', listStyle: 'none', margin: '0 0 12px', padding: 0 } as const;
const CHIP_STYLE = { border: '1px solid currentColor', borderRadius: '4px', padding: '4px 8px', overflowWrap: 'anywhere' } as const;
const FORM_STYLE = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: '12px', margin: '0 0 24px' } as const;
const FIELD_STYLE = { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0, maxWidth: '100%' } as const;
const CONTROL_STYLE = { minHeight: '44px', minWidth: '44px', maxWidth: '100%', padding: '0 8px' } as const;
const NAV_ROW_STYLE = { display: 'flex', flexWrap: 'wrap', gap: '8px 16px', margin: '0 0 16px' } as const;

/** The heading takes focus whenever the view changes (focusKey), so navigation is announced. */
function ReleasesHeading({ focusKey, text }: { focusKey: string; text: string }): ReactNode {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [focusKey]);
  return createElement('h1', { ref, tabIndex: -1 }, text);
}

/** A labelled, keyboard-reachable frame around one table. The frame is focusable so a narrow table can scroll by keyboard. */
function tableFrame(name: string, headers: readonly string[], rows: readonly ReactNode[]): ReactNode {
  return createElement(
    'div',
    { className: 'studio-table-frame', role: 'region', tabIndex: 0, 'aria-label': name },
    createElement(
      'table',
      null,
      createElement('caption', { style: CAPTION_STYLE }, name),
      createElement(
        'thead',
        null,
        createElement(
          'tr',
          null,
          ...headers.map((header) => createElement('th', { key: header, scope: 'col', style: HEAD_STYLE }, header)),
        ),
      ),
      createElement('tbody', null, ...rows),
    ),
  );
}

function linkOrNull(href: string | null, label: string): ReactNode {
  return href === null ? null : createElement('a', { href, style: LINK_STYLE }, label);
}

/** A required select. The placeholder is the empty value, which the browser refuses to submit. */
function optionsSelect(id: string, label: string, name: string, options: readonly ReleasesOptionView[]): ReactNode {
  return createElement(
    'div',
    { style: FIELD_STYLE },
    createElement('label', { htmlFor: id }, label),
    createElement(
      'select',
      { id, name, required: true, defaultValue: '', style: CONTROL_STYLE },
      createElement('option', { value: '' }, 'Choose a release'),
      ...options.map((option) => createElement('option', { key: option.value, value: option.value }, option.label)),
    ),
  );
}

/**
 * The choice note (which releases are listed), then either the form or the text that replaces it. The note always
 * shows, so the reader knows which releases a comparison can use.
 */
function CompareChoices({
  choices,
  form,
}: {
  choices: ReleaseCompareChoicesView;
  form: () => ReactNode;
}): ReactNode {
  const replaced = choices.unavailableText;
  return createElement(
    'div',
    null,
    createElement('p', { style: NOTE_STYLE }, choices.note),
    replaced === null ? form() : replaced === choices.note ? null : createElement('p', null, replaced),
  );
}

/** The compare form for the list: two required selects, submitted as GET. */
function CompareTwoForm({ choices }: { choices: ReleaseCompareChoicesView }): ReactNode {
  return createElement(
    'section',
    { style: SECTION_STYLE, 'aria-labelledby': 'compare-two-title' },
    createElement('h2', { id: 'compare-two-title' }, 'Compare two releases'),
    createElement(CompareChoices, {
      choices,
      form: () =>
        createElement(
          'form',
          { method: 'get', action: '/releases', style: FORM_STYLE },
          optionsSelect('compare-from', 'Compare from', 'release', choices.options),
          optionsSelect('compare-to', 'Compare to', 'compare', choices.options),
          createElement('button', { type: 'submit', style: CONTROL_STYLE }, 'Compare'),
        ),
    }),
  );
}

/** The compare form on one release: this release is sent as `release`, the other is chosen here. */
function CompareWithForm({
  release,
  choices,
  notice,
}: {
  release: string;
  choices: ReleaseCompareChoicesView;
  notice: string | null;
}): ReactNode {
  return createElement(
    'section',
    { style: SECTION_STYLE, 'aria-labelledby': 'compare-with-title' },
    createElement('h2', { id: 'compare-with-title' }, 'Compare with another release'),
    notice === null ? null : createElement('p', { role: 'status' }, notice),
    createElement(CompareChoices, {
      choices,
      form: () =>
        createElement(
          'form',
          { method: 'get', action: '/releases', style: FORM_STYLE },
          createElement('input', { type: 'hidden', name: 'release', value: release }),
          optionsSelect('compare-with', 'Compare with', 'compare', choices.options),
          createElement('button', { type: 'submit', style: CONTROL_STYLE }, 'Compare'),
        ),
    }),
  );
}

function ListBody({ view }: { view: ReleasesListView }): ReactNode {
  const headers = view.owner
    ? ['Release', 'Created (ICT)', 'Items', 'Channels pointing here', 'Notes', 'Open']
    : ['Release', 'Created (ICT)', 'Items', 'Channels pointing here', 'Open'];
  const rows = view.rows.map((row) =>
    createElement(
      'tr',
      { key: row.label },
      createElement('th', { scope: 'row', style: CELL_STYLE }, row.label),
      createElement('td', { style: CELL_STYLE }, createElement('time', { dateTime: row.whenIso }, row.when)),
      createElement('td', { style: CELL_STYLE }, row.items),
      createElement('td', { style: CELL_STYLE }, row.channels),
      ...(view.owner ? [createElement('td', { key: 'notes', style: CELL_STYLE }, row.notes ?? 'None')] : []),
      createElement('td', { style: CELL_STYLE }, createElement('a', { href: row.openHref, style: LINK_STYLE }, `Open ${row.label}`)),
    ),
  );
  return createElement(
    'section',
    { style: SECTION_STYLE, 'aria-label': 'Release history' },
    view.emptyText !== null
      ? createElement('p', { role: 'status' }, view.emptyText)
      : tableFrame('Release history, newest first', headers, rows),
    createElement(
      'nav',
      { 'aria-label': 'Release pages', style: NAV_ROW_STYLE },
      linkOrNull(view.newestHref, 'Newest releases'),
      linkOrNull(view.olderHref, 'Older releases'),
    ),
  );
}

function DetailBody({ view, onChanged }: { view: ReleaseDetailView; onChanged: () => void }): ReactNode {
  return createElement(
    'div',
    null,
    createElement('p', null, createElement('a', { href: view.backHref, style: LINK_STYLE }, 'Back to all releases')),
    createElement(
      'p',
      null,
      'Published ',
      createElement('time', { dateTime: view.whenIso }, view.when),
      ' (ICT). Releases are immutable.',
    ),
    createElement(
      'ul',
      { style: CHIPS_STYLE, 'aria-label': 'Release facts' },
      ...view.chips.map((chip) =>
        createElement('li', { key: chip.label, style: CHIP_STYLE }, `${chip.label}: `, createElement('code', { style: NOTE_STYLE }, chip.value)),
      ),
    ),
    createElement('p', null, `Channels pointing here: ${view.channels}`),
    view.owner ? createElement('p', { style: NOTE_STYLE }, `Notes: ${view.notes ?? 'None'}`) : null,
    createElement(CompareWithForm, { release: view.release, choices: view.compare, notice: view.compareNotice }),
    view.actions === undefined || view.actions === null
      ? null
      : createElement(OwnerReleaseActions, { actions: view.actions, releaseId: view.release, onChanged }),
    view.itemsEmptyText !== null
      ? createElement('p', { role: 'status' }, view.itemsEmptyText)
      : createElement(
          'section',
          { style: SECTION_STYLE },
          tableFrame(
            'Items in this release',
            ['Item', 'Scope', 'Token values'],
            view.items.map((row) =>
              createElement(
                'tr',
                { key: `${row.item}|${row.scope}` },
                createElement('th', { scope: 'row', style: CELL_STYLE }, row.item),
                createElement('td', { style: CELL_STYLE }, row.scope),
                createElement('td', { style: CELL_STYLE }, row.values),
              ),
            ),
          ),
        ),
  );
}

function CompareBody({ view }: { view: ReleaseCompareView }): ReactNode {
  return createElement(
    'div',
    null,
    createElement('p', null, createElement('a', { href: view.backHref, style: LINK_STYLE }, 'Back to all releases')),
    createElement(CompareWithForm, { release: view.from, choices: view.compare, notice: null }),
    createElement('p', { role: 'status' }, view.summary),
    view.emptyText !== null
      ? createElement('p', null, view.emptyText)
      : tableFrame(
          'Token values that differ',
          ['Item', 'Scope', 'Token', 'Mode', view.beforeLabel, view.afterLabel],
          view.rows.map((row, index) =>
            createElement(
              'tr',
              { key: `${index}` },
              createElement('th', { scope: 'row', style: CELL_STYLE }, row.item),
              createElement('td', { style: CELL_STYLE }, row.scope),
              createElement('td', { style: CELL_STYLE }, row.token),
              createElement('td', { style: CELL_STYLE }, row.mode),
              createElement('td', { style: CELL_STYLE }, row.before),
              createElement('td', { style: CELL_STYLE }, row.after),
            ),
          ),
        ),
  );
}

/**
 * The release history screen. The one piece of view state is which view shows, and that comes from the URL
 * (the server reads the query). The shell provides the main landmark.
 */
export function ReleasesScreen({
  view,
  onChanged = () => undefined,
}: {
  view: ReleasesScreenView;
  /** Refreshes the page after an owner action saves (the route wrapper passes router.refresh). */
  onChanged?: () => void;
}): ReactNode {
  if (view.kind === 'list') {
    return createElement(
      'div',
      null,
      createElement(ReleasesHeading, { focusKey: view.focusKey, text: 'Releases' }),
      createElement(
        'p',
        null,
        "Every release is an immutable snapshot of the tokens. This page only reads: nothing is published here. The owner can move a channel or restore drafts from a release's own page.",
      ),
      createElement(CompareTwoForm, { choices: view.compare }),
      createElement(ListBody, { view }),
    );
  }
  if (view.kind === 'detail') {
    return createElement(
      'div',
      null,
      createElement(ReleasesHeading, { focusKey: view.focusKey, text: view.heading }),
      createElement(DetailBody, { view, onChanged }),
    );
  }
  if (view.kind === 'compare') {
    return createElement(
      'div',
      null,
      createElement(ReleasesHeading, { focusKey: view.focusKey, text: view.heading }),
      createElement(CompareBody, { view }),
    );
  }
  return createElement(
    'div',
    null,
    createElement(ReleasesHeading, { focusKey: view.focusKey, text: 'Releases' }),
    createElement('p', { role: 'status' }, view.message),
    createElement('p', null, createElement('a', { href: view.backHref, style: LINK_STYLE }, 'Back to all releases')),
  );
}
