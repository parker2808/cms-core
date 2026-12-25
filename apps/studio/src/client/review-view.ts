'use client';

/**
 * Review and publish read screen (S5 U1; WF-8.1 without its actions; S5 U1b adds the before and after sample).
 * Owner only: the page renders ReviewOwnerOnlyPanel for anyone else and reads no review data. No next/* and no
 * import of the ./release entry. The server builds every string and every CSS string
 * (src/server/releases/review-screen.ts, review-sample.ts), so this file only lays them out and renders them as
 * text. The one piece of state is which side of the sample shows (ReviewSample).
 *
 * Status is text, never colour alone. Width: a 430 px phone must not scroll the page. Each table sits in its
 * own scrolling frame, and long names wrap inside their cells.
 */

import { createElement, type ReactNode, type RefObject, useEffect, useId, useReducer, useRef, useState } from 'react';

import { PublishControl } from './publish-dialog.ts';
import { RevertControl } from './revert-dialog.ts';
import { CHANGES_HEADING_ID, focusMovesToChanges, type RevertOutcome, revertOutcomeAfter } from './review-actions.ts';
import { PreviewFrame, SAMPLE_DESCRIPTION } from './tokens-preview.ts';

/** The Revert control of one changed row (S5 U2). Absent when there is no release to revert to. */
export type ReviewRevertView = {
  /** The draft's project key as stored, or null for the shared layer. */
  scopeKey: string | null;
  /** The draft revision the review read: the revert names it, so a later save is refused as stale. */
  expectedRevision: number;
  /** What revert does, as text, shown before the owner confirms. */
  effect: string;
};

export type ReviewChangeRowView = {
  /** Kind and key, for example "tokens/default". */
  item: string;
  /** "Shared" or the project key. */
  scope: string;
  /** "Added", "Changed" or "Removed". */
  change: string;
  /** Draft revision, for example "revision 3". */
  revision: string;
  /** The row's Revert control, or null when none is offered (no actions, or no release yet). */
  revert: ReviewRevertView | null;
};

/** The owner's publish controls (S5 U2). Null in a read-only view: no control and no checksum is shown. */
export type ReviewActionsView = {
  /** The release the publish creates, for example 13. */
  nextSeq: number;
  /** The checksum the review computed; the publish sends it back so a changed draft or channel is refused. */
  draftSetChecksum: string;
  /** The notes the dialog starts with, suggested from the diff. The owner may edit them. */
  suggestedNotes: string;
  /** Why publish is off, as text, or null when it is available. */
  disabledReason: string | null;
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

export type ReviewSampleScopeView = {
  /** "Shared", or the project's name with its key, as text. */
  label: string;
  /** The page with this scope selected. */
  href: string;
  current: boolean;
};

/** One side of the before and after sample: scoped CSS (null when it cannot be shown) and its scope class. */
export type ReviewSampleSideView = { css: string | null; scopeClass: string };

export type ReviewSampleView = {
  /** The scope the sample shows, as text. */
  label: string;
  /** The scopes this review changes, shared first. */
  scopes: readonly ReviewSampleScopeView[];
  /** What the before side is, as text: the latest release, or the package values before any release. */
  beforeNote: string;
  /** What the after side is, as text: the next release. */
  afterNote: string;
  before: ReviewSampleSideView;
  after: ReviewSampleSideView;
  /** Colour token names in schema order: one swatch each. */
  colorNames: readonly string[];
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
  /** The before and after sample, or null when no scope changes. */
  sample: ReviewSampleView | null;
  /** The owner's publish controls and the row Revert controls, or null for a read-only view. */
  actions: ReviewActionsView | null;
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
const NOTE_STYLE = { overflowWrap: 'anywhere' } as const;
const LIST_STYLE = { margin: '0 0 12px', paddingLeft: '1.25em', overflowWrap: 'anywhere' } as const;
const SCOPE_LIST_STYLE = { display: 'flex', flexWrap: 'wrap', gap: '8px', listStyle: 'none', margin: '0 0 12px', padding: 0 } as const;
const SIDE_GROUP_STYLE = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', margin: '0 0 12px' } as const;
const SIDE_BUTTON_STYLE = { minHeight: '44px', minWidth: '44px', padding: '0 12px', maxWidth: '100%', overflowWrap: 'anywhere' } as const;
const SIDE_CURRENT_STYLE = { fontWeight: 700, textDecoration: 'underline', textUnderlineOffset: '4px' } as const;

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

/**
 * A section with its heading. A heading with a ref is focusable from script (tabIndex -1): the Changes heading is the
 * focus target when a revert's row leaves the table, so it stays reachable after a refresh.
 */
function section(id: string, heading: string, children: ReactNode[], headingRef?: RefObject<HTMLHeadingElement | null>): ReactNode {
  const headingProps = headingRef === undefined ? { id } : { id, ref: headingRef, tabIndex: -1 };
  return createElement('section', { 'aria-labelledby': id, style: SECTION_STYLE }, createElement('h2', headingProps, heading), ...children);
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

/**
 * What the Changes section needs from the screen: the refresh after a change, the held revert outcome and its setter,
 * and the heading ref that takes focus when an outcome lands.
 */
type ChangesProps = {
  onChanged: () => void;
  outcome: RevertOutcome | null;
  onOutcome: (outcome: RevertOutcome) => void;
  headingRef: RefObject<HTMLHeadingElement | null>;
};

function changesSection(view: ReviewScreenView, props: ChangesProps): ReactNode {
  const { onChanged, outcome, onOutcome, headingRef } = props;
  const withRevert = view.actions !== null;
  const rows = view.changes.map((row) =>
    createElement(
      'tr',
      { key: `${row.scope}:${row.item}` },
      // The row header names the scope too, so each row is distinct to a screen reader.
      createElement('th', { scope: 'row', style: CELL_STYLE }, `${row.item}, ${row.scope}`),
      createElement('td', { style: CELL_STYLE }, row.scope),
      createElement('td', { style: CELL_STYLE }, row.change),
      createElement('td', { style: CELL_STYLE }, row.revision),
      !withRevert
        ? null
        : createElement(
            'td',
            { style: CELL_STYLE },
            row.revert === null
              ? 'No release to revert to yet.'
              : createElement(RevertControl, {
                  item: row.item,
                  scope: row.scope,
                  revert: row.revert,
                  onChanged,
                  onOutcome,
                }),
          ),
    ),
  );
  // The outcome of a revert is held here, above the table, so it stays on screen when the row is removed by a refresh.
  const held =
    outcome === null
      ? null
      : createElement(
          'p',
          outcome.alert
            ? { key: 'outcome', role: 'alert', style: NOTE_STYLE }
            : { key: 'outcome', role: 'status', 'aria-live': 'polite', style: NOTE_STYLE },
          outcome.text,
        );
  return section(CHANGES_HEADING_ID, 'Changes', [
    view.noChanges === null ? null : createElement('p', { key: 'none', role: 'status' }, view.noChanges),
    held,
    view.changes.length === 0
      ? null
      : tableFrame(
          'Changed items',
          withRevert ? ['Item', 'Scope', 'Change', 'Draft', 'Revert'] : ['Item', 'Scope', 'Change', 'Draft'],
          rows,
        ),
  ], headingRef);
}

function diffSection(view: ReviewScreenView): ReactNode {
  const rows = view.diff.map((row, index) =>
    createElement(
      'tr',
      { key: index },
      // The row header names scope and mode too: the same token appears once per mode and per scope.
      createElement('th', { scope: 'row', style: CELL_STYLE }, `${row.token}, ${row.scope}, ${row.mode}`),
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
      createElement('th', { scope: 'row', style: CELL_STYLE }, row.channel),
      createElement('td', { style: CELL_STYLE }, row.now),
      createElement('td', { style: CELL_STYLE }, row.moves),
    ),
  );
  // The region is named for its pointers, not "Live channels", which is the heading of this same section.
  return section('review-impact-heading', 'Live channels', [
    createElement(
      'p',
      { key: 'intro', style: NOTE_STYLE },
      'Each live channel on the latest pointer moves to the next release when publish succeeds. Pinned channels stay where they are.',
    ),
    view.channels.length === 0
      ? createElement('p', { key: 'none' }, 'No live channel is on the latest pointer.')
      : tableFrame('Channel pointers', ['Channel', 'Now', 'After publish'], rows),
  ]);
}

export type ReviewSampleSide = 'before' | 'after';

const SIDES: readonly ReviewSampleSide[] = ['before', 'after'];
const SIDE_LABEL: Record<ReviewSampleSide, string> = { before: 'Before', after: 'After' };

function sideToggle(side: ReviewSampleSide, pressed: boolean, onClick: () => void): ReactNode {
  return createElement(
    'button',
    {
      key: side,
      type: 'button',
      'aria-pressed': pressed,
      onClick,
      style: pressed ? { ...SIDE_BUTTON_STYLE, ...SIDE_CURRENT_STYLE } : SIDE_BUTTON_STYLE,
    },
    SIDE_LABEL[side],
  );
}

/**
 * The before and after sample as plain markup (no hooks), so a test can walk its tree. The sample is the S4
 * token preview shape: a light sample at 390 px in its own scrolling frame, with its scoped CSS in a style
 * element. Scope links are plain links to the page with another scope. When a side cannot be scoped, it shows
 * the unavailable notice and no sample, because a sample with the wrong values would mislead.
 */
export function ReviewSampleSection(props: {
  sample: ReviewSampleView;
  side: ReviewSampleSide;
  onSide: (side: ReviewSampleSide) => void;
  id: string;
}): ReactNode {
  const { sample } = props;
  const current = sample[props.side];
  const noteId = `${props.id}-note`;
  return createElement(
    'section',
    { 'aria-labelledby': 'review-sample-heading', style: SECTION_STYLE },
    createElement('h2', { id: 'review-sample-heading' }, 'Before and after'),
    createElement('p', { key: 'scope', style: NOTE_STYLE }, `Sample for ${sample.label}.`),
    createElement(
      'nav',
      { key: 'scopes', 'aria-label': 'Sample scope' },
      createElement(
        'ul',
        { style: SCOPE_LIST_STYLE },
        ...sample.scopes.map((scope) =>
          createElement(
            'li',
            { key: scope.href },
            createElement(
              'a',
              { href: scope.href, style: LINK_STYLE, 'aria-current': scope.current ? 'true' : undefined },
              scope.label,
            ),
          ),
        ),
      ),
    ),
    createElement(
      'div',
      { key: 'sides', role: 'group', 'aria-label': 'Sample side', style: SIDE_GROUP_STYLE },
      ...SIDES.map((side) => sideToggle(side, props.side === side, () => props.onSide(side))),
    ),
    createElement('p', { key: 'before-note', style: NOTE_STYLE }, sample.beforeNote),
    createElement('p', { key: 'after-note', style: NOTE_STYLE }, sample.afterNote),
    current.css === null
      ? createElement(
          'p',
          { key: 'unavailable', role: 'status', style: NOTE_STYLE },
          'Preview is not available. The values could not be shown here.',
        )
      : createElement(
          'div',
          { key: 'frame' },
          createElement('p', { id: noteId, style: NOTE_STYLE }, SAMPLE_DESCRIPTION),
          PreviewFrame({
            css: current.css,
            scopeClass: current.scopeClass,
            mode: 'light',
            width: 390,
            inputId: `${props.id}-input`,
            colorNames: sample.colorNames,
            describedBy: noteId,
            name: 'Before and after sample',
          }),
        ),
  );
}

/** The sample's one piece of state: which side shows. It starts on after, the next release. */
export function ReviewSample({ sample }: { sample: ReviewSampleView }): ReactNode {
  const [side, setSide] = useState<ReviewSampleSide>('after');
  const id = useId();
  return ReviewSampleSection({ sample, side, onSide: setSide, id });
}

/**
 * The Publish section (S5 U2): the notes, the Publish trigger and its confirm dialog, and a link back to editing.
 * Shown only with actions. The dialog names every live channel that moves, so it is built from the channel rows.
 */
function publishSection(view: ReviewScreenView, onChanged: () => void, onPublished: () => void): ReactNode {
  if (view.actions === null) return null;
  return section('review-publish-heading', 'Publish', [
    createElement(PublishControl, {
      key: 'publish',
      actions: view.actions,
      channels: view.channels.map((row) => row.channel),
      onChanged,
      onPublished,
    }),
    createElement('p', { key: 'back' }, createElement('a', { href: '/tokens', style: LINK_STYLE }, 'Back to editing')),
  ]);
}

/**
 * The review screen body: heading, the latest and next release, the size, the changes (with Revert when the owner
 * has actions), the flat value diff, the before and after sample, the checks, the channels that would move, and the
 * Publish section. The shell provides the main landmark. `onChanged` runs after a publish or a revert succeeds, so
 * the page reads the review again (the router refresh is passed in by the route wrapper, which owns next/*).
 */
export function ReviewScreen({ view, onChanged = noop }: { view: ReviewScreenView; onChanged?: () => void }): ReactNode {
  // The revert outcome is held here, so the row that reported it can leave the table without taking its message along.
  // A revert replaces the held outcome, and a successful publish clears it (revertOutcomeAfter).
  const [outcome, dispatchOutcome] = useReducer(revertOutcomeAfter, null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    // After every change of the view (a refresh) and of the held outcome. A refresh that removes a row also removes its
    // focused trigger or its open dialog, and focus falls back to the body; then focus goes to the Changes heading. This
    // does not depend on the dialog's own close handler.
    const active = document.activeElement;
    const focusInPage = active !== null && active !== document.body && active.isConnected;
    const moves = focusMovesToChanges({
      outcomeHeld: outcome !== null,
      dialogOpen: document.querySelector('dialog[open]') !== null,
      focusInPage,
    });
    if (moves) headingRef.current?.focus();
  }, [view, outcome]);
  return createElement(
    'div',
    null,
    createElement('h1', null, 'Review and publish'),
    createElement(
      'p',
      null,
      view.actions === null
        ? 'Review what changed in the drafts before the next release. This page only reads: nothing is published or changed here.'
        : 'Review what changed in the drafts before the next release. Nothing is published until you confirm Publish.',
    ),
    createElement('p', { role: 'status' }, `${view.latest} ${view.next}`),
    createElement('p', null, view.size),
    changesSection(view, {
      onChanged,
      outcome,
      onOutcome: (next: RevertOutcome) => dispatchOutcome({ type: 'revert', outcome: next }),
      headingRef,
    }),
    diffSection(view),
    view.sample === null ? null : createElement(ReviewSample, { key: 'sample', sample: view.sample }),
    checksSection(view),
    impactSection(view),
    publishSection(view, onChanged, () => dispatchOutcome({ type: 'published' })),
  );
}

function noop(): void {}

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
