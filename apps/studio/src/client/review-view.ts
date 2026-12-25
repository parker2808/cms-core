'use client';

/**
 * Review and publish read screen (S5 U1; WF-8.1 without its actions). Owner only: the page renders
 * ReviewOwnerOnlyPanel for anyone else and reads no review data. Pure markup: no next/*, no hooks, and no
 * import of the ./release entry. The server builds every string (src/server/releases/review-screen.ts), so
 * this file only lays them out and renders them as text.
 *
 * Status is text, never colour alone. Width: a 430 px phone must not scroll the page. Each table sits in its
 * own scrolling frame, and long names wrap inside their cells.
 */

import { createElement, type ReactNode } from 'react';

export type ReviewChangeRowView = {
  /** Kind and key, for example "tokens/default". */
  item: string;
  /** "Shared" or the project key. */
  scope: string;
  /** "Added", "Changed" or "Removed". */
  change: string;
  /** Draft revision, for example "revision 3". */
  revision: string;
};

export type ReviewDiffRowView = {
  scope: string;
  token: string;
  /** "Light" or "Dark". */
  mode: string;
  /** The value as text, or "Not set". */
  before: string;
  /** The value as text, or "Removed". */
  after: string;
};

export type ReviewChannelRowView = {
  /** Project key and channel name, for example "lil-p production". */
  channel: string;
  /** Where the channel points now, as text: "r12", "No release" or "An earlier release". */
  now: string;
  /** Where it points after publish, for example "r13". */
  moves: string;
};

export type ReviewScreenView = {
  /** "Latest release r12." or "No release yet." */
  latest: string;
  /** "The next release is r13." */
  next: string;
  /** Size of the next release, for example "3 items, 2.0 KiB". */
  size: string;
  /** Notice when no draft differs from the latest release, or null. */
  noChanges: string | null;
  changes: readonly ReviewChangeRowView[];
  /** Shown instead of the diff table when no value differs (first-release wording is the server's). */
  diffEmpty: string;
  diff: readonly ReviewDiffRowView[];
  /** Blocking issues as text, excluding the nothing-to-publish case (it has its own notice). */
  blocking: readonly string[];
  warnings: readonly string[];
  /** Whether publishing is blocked, as text. */
  publishNote: string;
  channels: readonly ReviewChannelRowView[];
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
const SECTION_STYLE = { margin: '0 0 24px', minWidth: 0 } as const;
const CAPTION_STYLE = { overflowWrap: 'anywhere', textAlign: 'left', padding: '0 0 8px' } as const;
const HEAD_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top' } as const;
// Table cells break only where a word does not fit (break-word), so short words stay whole. A long unspaced
// name widens its table, and the frame scrolls it: the page itself never scrolls sideways. Prose and lists
// are not cells, so they wrap anywhere (anywhere lets a long name break inside a narrow block).
const CELL_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', overflowWrap: 'break-word' } as const;
const NAME_STYLE = { padding: '8px', textAlign: 'left', verticalAlign: 'top', overflowWrap: 'break-word' } as const;
const NOTE_STYLE = { overflowWrap: 'anywhere' } as const;
const LIST_STYLE = { margin: '0 0 12px', paddingLeft: '1.25em', overflowWrap: 'anywhere' } as const;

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

function section(id: string, heading: string, children: ReactNode[]): ReactNode {
  return createElement('section', { 'aria-labelledby': id, style: SECTION_STYLE }, createElement('h2', { id }, heading), ...children);
}

function issueList(id: string, heading: string, items: readonly string[], empty: string): ReactNode {
  return createElement(
    'div',
    null,
    createElement('h3', { id }, heading),
    items.length === 0
      ? createElement('p', { style: NOTE_STYLE }, empty)
      : createElement('ul', { style: LIST_STYLE }, ...items.map((text, index) => createElement('li', { key: index }, text))),
  );
}

function changesSection(view: ReviewScreenView): ReactNode {
  const rows = view.changes.map((row) =>
    createElement(
      'tr',
      { key: `${row.scope}:${row.item}` },
      // The row header names the scope too, so each row is distinct to a screen reader.
      createElement('th', { scope: 'row', style: NAME_STYLE }, `${row.item}, ${row.scope}`),
      createElement('td', { style: CELL_STYLE }, row.scope),
      createElement('td', { style: CELL_STYLE }, row.change),
      createElement('td', { style: CELL_STYLE }, row.revision),
    ),
  );
  return section('review-changes-heading', 'Changes', [
    view.noChanges === null ? null : createElement('p', { key: 'none', role: 'status' }, view.noChanges),
    view.changes.length === 0 ? null : tableFrame('Changed items', ['Item', 'Scope', 'Change', 'Draft'], rows),
  ]);
}

function diffSection(view: ReviewScreenView): ReactNode {
  const rows = view.diff.map((row, index) =>
    createElement(
      'tr',
      { key: index },
      // The row header names scope and mode too: the same token appears once per mode and per scope.
      createElement('th', { scope: 'row', style: NAME_STYLE }, `${row.token}, ${row.scope}, ${row.mode}`),
      createElement('td', { style: CELL_STYLE }, row.scope),
      createElement('td', { style: CELL_STYLE }, row.mode),
      createElement('td', { style: CELL_STYLE }, row.before),
      createElement('td', { style: CELL_STYLE }, row.after),
    ),
  );
  return section('review-diff-heading', 'Value changes', [
    view.diff.length === 0
      ? createElement('p', { key: 'none' }, view.diffEmpty)
      : tableFrame('Token value changes', ['Token', 'Scope', 'Mode', 'Before', 'After'], rows),
  ]);
}

function checksSection(view: ReviewScreenView): ReactNode {
  return section('review-checks-heading', 'Checks', [
    createElement('p', { key: 'status', role: 'status' }, view.publishNote),
    issueList('review-blocking-heading', 'Blocking', view.blocking, 'No blocking issues.'),
    issueList('review-warnings-heading', 'Warnings', view.warnings, 'No warnings.'),
  ]);
}

function impactSection(view: ReviewScreenView): ReactNode {
  const rows = view.channels.map((row) =>
    createElement(
      'tr',
      { key: row.channel },
      createElement('th', { scope: 'row', style: NAME_STYLE }, row.channel),
      createElement('td', { style: CELL_STYLE }, row.now),
      createElement('td', { style: CELL_STYLE }, row.moves),
    ),
  );
  return section('review-impact-heading', 'Channels that move', [
    createElement(
      'p',
      { key: 'intro', style: NOTE_STYLE },
      'Each live channel on the latest pointer moves to the next release when publish succeeds. Pinned channels stay where they are.',
    ),
    view.channels.length === 0
      ? createElement('p', { key: 'none' }, 'No live channel is on the latest pointer.')
      : tableFrame('Live channels that move', ['Channel', 'Now', 'After publish'], rows),
  ]);
}

/**
 * The review screen body: heading, the latest and next release, the size, the changes, the flat value
 * diff, the checks, and the channels that would move. Read only: it renders no button or form. The shell
 * provides the main landmark.
 */
export function ReviewScreen({ view }: { view: ReviewScreenView }): ReactNode {
  return createElement(
    'div',
    null,
    createElement('h1', null, 'Review and publish'),
    createElement(
      'p',
      null,
      'Review what changed in the drafts before the next release. This page only reads: nothing is published or changed here.',
    ),
    createElement('p', { role: 'status' }, `${view.latest} ${view.next}`),
    createElement('p', null, view.size),
    changesSection(view),
    diffSection(view),
    checksSection(view),
    impactSection(view),
  );
}

/** Shown to a signed-in member who is not the owner. No review data is read for this panel. */
export function ReviewOwnerOnlyPanel(): ReactNode {
  return createElement(
    'div',
    null,
    createElement('h1', null, 'Review and publish'),
    createElement('p', { role: 'status' }, 'Only the workspace owner can review and publish releases.'),
    createElement('p', null, createElement('a', { href: '/', style: LINK_STYLE }, 'Back to Studio home')),
  );
}
