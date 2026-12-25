'use client';

/**
 * Token preview and contrast card (S4 P17; design S4-p17-preview-design.md, with its Review notes). The
 * sample is an in-page block, not an iframe: the server scopes the renderer's CSS to
 * `.cms-core.studio-token-preview`, so the sample gets the values and cascade a project site gets. Mode and
 * width are client state. Width sizes the sample inside a scrolling frame; it is not device emulation.
 *
 * The sample is `inert`, so its controls are not tab stops and assistive technology skips it. Contrast
 * results are text in the card below the table. Pure markup apart from useState and useId: no next/* and no
 * import of the ./release entry (it is server only). The server builds every string (src/server/tokens/preview-view.ts).
 */

import { createElement, type ReactNode, useId, useState } from 'react';

export type PreviewMode = 'light' | 'dark';
export type PreviewWidth = 390 | 768 | 1440;

export const PREVIEW_MODES: readonly PreviewMode[] = ['light', 'dark'];
export const PREVIEW_WIDTHS: readonly PreviewWidth[] = [390, 768, 1440];
export const DEFAULT_PREVIEW_WIDTH: PreviewWidth = 390;
/** Text description of the sample, outside the inert block, linked from the preview region. */
export const SAMPLE_DESCRIPTION =
  'Sample contents: headings, muted and body text, a mono line, Primary and Default buttons, a labelled field, a panel, a focus outline, four status chips and a swatch for each colour token. The sample is not interactive.';

const MODE_LABEL: Record<PreviewMode, string> = { light: 'Light', dark: 'Dark' };
const CHIPS = [
  { name: 'builder-success', label: 'Success' },
  { name: 'builder-warning', label: 'Warning' },
  { name: 'builder-danger', label: 'Danger' },
  { name: 'builder-info', label: 'Info' },
] as const;

export type TokensPreviewProps = {
  /** Scoped CSS for the sample. '' when no token differs from the package; null when the preview is not available. */
  css: string | null;
  /** Class added to the sample wrapper (the server scoped the CSS to it). */
  scopeClass: string;
  /** Saved draft revision of the layer the page edits. */
  revision: number;
  /** Colour token names in schema order: one swatch each. */
  colorNames: readonly string[];
};

export type ContrastScopeView = {
  /** `shared`, or a project key. */
  scope: string;
  /** "Shared", or the project's name (text). */
  label: string;
  /** "All checks pass", or "N of M checks fail". */
  status: string;
  /** One written line per failing check, light before dark. Empty when all checks pass. */
  lines: readonly string[];
};

export type ContrastCardView = {
  /** Failing scopes first, at most 50. */
  scopes: readonly ContrastScopeView[];
  /** Scopes past the 50 shown. */
  more: number;
};

const SECTION_STYLE = { margin: '0 0 16px', minWidth: 0, maxWidth: '100%' } as const;
const TOGGLE_STYLE = { minHeight: '44px', minWidth: '44px', padding: '0 12px', maxWidth: '100%', overflowWrap: 'anywhere' } as const;
const TOGGLE_CURRENT_STYLE = { fontWeight: 700, textDecoration: 'underline', textUnderlineOffset: '4px' } as const;
const GROUP_STYLE = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', margin: '0 0 12px' } as const;
const NOTE_STYLE = { overflowWrap: 'anywhere', margin: '0 0 8px' } as const;
const FRAME_NOTE_STYLE = { ...NOTE_STYLE, margin: '8px 0 0' } as const;
const WRAP_STYLE = { minHeight: 0, boxSizing: 'border-box', padding: '16px', maxWidth: 'none' } as const;
const ROW_STYLE = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', margin: '0 0 12px' } as const;
const EYEBROW_STYLE = { margin: '0 0 4px', color: 'var(--builder-muted)', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.08em', overflowWrap: 'anywhere' } as const;
const HEADING_STYLE = { margin: '0 0 4px', color: 'var(--builder-text)', font: '700 1.25rem/1.2 var(--builder-font-display)', overflowWrap: 'anywhere' } as const;
const MUTED_STYLE = { margin: '0 0 8px', color: 'var(--builder-muted)', overflowWrap: 'anywhere' } as const;
const MONO_STYLE = { margin: '0 0 12px', color: 'var(--builder-text)', fontFamily: 'var(--builder-font-mono)', overflowWrap: 'anywhere' } as const;
const PRIMARY_BUTTON_STYLE = {
  minHeight: '44px',
  padding: '0 16px',
  maxWidth: '100%',
  background: 'var(--builder-accent)',
  color: 'var(--builder-accent-text)',
  border: '1px solid var(--builder-accent)',
  borderRadius: 'var(--builder-radius-sm)',
  font: 'inherit',
} as const;
const DEFAULT_BUTTON_STYLE = {
  ...PRIMARY_BUTTON_STYLE,
  background: 'var(--builder-raised)',
  color: 'var(--builder-text)',
  border: '1px solid var(--builder-border)',
} as const;
const LABEL_STYLE = { display: 'inline-block', margin: '0 0 4px', color: 'var(--builder-text)', overflowWrap: 'anywhere' } as const;
const INPUT_STYLE = {
  minHeight: '44px',
  maxWidth: '100%',
  boxSizing: 'border-box',
  padding: '0 12px',
  background: 'var(--builder-surface)',
  color: 'var(--builder-text)',
  border: '1px solid var(--builder-border)',
  borderRadius: 'var(--builder-radius-sm)',
  font: 'inherit',
} as const;
const PANEL_STYLE = {
  margin: '0 0 12px',
  padding: '12px',
  color: 'var(--builder-text)',
  background: 'var(--builder-surface)',
  border: '1px solid var(--builder-border)',
  borderRadius: 'var(--builder-radius)',
  boxShadow: 'var(--builder-shadow)',
  overflowWrap: 'anywhere',
} as const;
const FOCUS_STYLE = {
  display: 'inline-block',
  padding: '4px 8px',
  color: 'var(--builder-text)',
  outline: '2px solid var(--builder-focus)',
  outlineOffset: '2px',
} as const;
const CHIP_STYLE = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: '28px',
  padding: '0 8px',
  border: '1px solid currentColor',
  borderRadius: '999px',
} as const;
const SWATCH_ITEM_STYLE = { display: 'inline-flex', alignItems: 'center', gap: '6px', maxWidth: '100%' } as const;
const SWATCH_STYLE = {
  display: 'inline-block',
  flexShrink: 0,
  width: '16px',
  height: '16px',
  borderRadius: '4px',
  border: '1px solid var(--builder-border)',
} as const;
const CODE_STYLE = { fontFamily: 'var(--builder-font-mono)', color: 'var(--builder-text)', overflowWrap: 'anywhere' } as const;
const BLOCK_STYLE = { margin: '0 0 12px', minWidth: 0 } as const;
const SCOPE_HEADING_STYLE = { margin: '0 0 4px', overflowWrap: 'anywhere' } as const;
const LIST_STYLE = { margin: 0, paddingLeft: '20px', overflowWrap: 'anywhere' } as const;

function toggle(label: string, pressed: boolean, onClick: () => void, key: string): ReactNode {
  return createElement(
    'button',
    {
      key,
      type: 'button',
      'aria-pressed': pressed,
      onClick,
      style: pressed ? { ...TOGGLE_STYLE, ...TOGGLE_CURRENT_STYLE } : TOGGLE_STYLE,
    },
    label,
  );
}

/** Mode and width toggles. Each is a native button with aria-pressed; the current one is also bold and underlined. */
export function PreviewToggles(props: {
  mode: PreviewMode;
  width: PreviewWidth;
  onMode: (mode: PreviewMode) => void;
  onWidth: (width: PreviewWidth) => void;
}): ReactNode {
  return createElement(
    'div',
    null,
    createElement(
      'div',
      { role: 'group', 'aria-label': 'Preview mode', style: GROUP_STYLE },
      ...PREVIEW_MODES.map((mode) =>
        toggle(MODE_LABEL[mode], props.mode === mode, () => props.onMode(mode), `mode-${mode}`),
      ),
    ),
    createElement(
      'div',
      { role: 'group', 'aria-label': 'Preview width', style: GROUP_STYLE },
      ...PREVIEW_WIDTHS.map((width) =>
        toggle(`${width} px`, props.width === width, () => props.onWidth(width), `width-${width}`),
      ),
    ),
  );
}

function swatch(name: string): ReactNode {
  return createElement(
    'span',
    { key: name, style: SWATCH_ITEM_STYLE },
    createElement('span', { 'aria-hidden': 'true', style: { ...SWATCH_STYLE, background: `var(--${name})` } }),
    createElement('code', { style: CODE_STYLE }, name),
  );
}

function sampleChildren(inputId: string, colorNames: readonly string[]): ReactNode[] {
  return [
    createElement('p', { key: 'eyebrow', style: EYEBROW_STYLE }, 'Eyebrow'),
    createElement('p', { key: 'heading', style: HEADING_STYLE }, 'Sample heading'),
    createElement('p', { key: 'muted', style: MUTED_STYLE }, 'Muted text for secondary copy.'),
    createElement('p', { key: 'body' }, 'Body text uses the text colour. Buttons follow the accent.'),
    createElement('p', { key: 'mono', style: MONO_STYLE }, 'Mono line: builder-font-mono'),
    createElement(
      'div',
      { key: 'buttons', style: ROW_STYLE },
      createElement('button', { type: 'button', style: PRIMARY_BUTTON_STYLE }, 'Primary'),
      createElement('button', { type: 'button', style: DEFAULT_BUTTON_STYLE }, 'Default'),
    ),
    createElement(
      'div',
      { key: 'field' },
      createElement('label', { htmlFor: inputId, style: LABEL_STYLE }, 'Sample field'),
      createElement('input', { id: inputId, type: 'text', defaultValue: 'Sample value', style: INPUT_STYLE }),
    ),
    createElement('div', { key: 'panel', style: PANEL_STYLE }, 'Panel with radius and shadow.'),
    createElement('span', { key: 'focus', style: FOCUS_STYLE }, 'Focus outline sample'),
    createElement(
      'div',
      { key: 'chips', style: ROW_STYLE },
      ...CHIPS.map((chip) =>
        createElement(
          'span',
          { key: chip.name, style: { ...CHIP_STYLE, color: `var(--${chip.name})` } },
          chip.label,
        ),
      ),
    ),
    createElement(
      'div',
      { key: 'swatches', style: ROW_STYLE },
      ...colorNames.map((name) => swatch(name)),
    ),
  ];
}

/**
 * The scrolling frame and the sample. The frame is the scroll container (a named, focusable region, as the
 * table frame is). The wrapper carries the scope class and data-theme; its width sizes the sample only. The
 * style element is omitted when there is nothing to scope, so the sample shows package values.
 */
export function PreviewFrame(props: {
  css: string;
  scopeClass: string;
  mode: PreviewMode;
  width: PreviewWidth;
  inputId: string;
  colorNames: readonly string[];
  /** Id of the text description outside the sample (what the sample contains). */
  describedBy: string;
  /** The region's name. The token screen keeps the default; the review sample names its own. */
  name?: string;
}): ReactNode {
  return createElement(
    'div',
    {
      className: 'studio-table-frame',
      role: 'region',
      tabIndex: 0,
      'aria-label': props.name ?? 'Preview sample',
      'aria-describedby': props.describedBy,
    },
    createElement(
      'div',
      {
        className: `cms-core ${props.scopeClass}`,
        'data-theme': props.mode,
        style: { ...WRAP_STYLE, width: `${props.width}px` },
      },
      props.css === '' ? null : createElement('style', null, props.css),
      createElement('div', { inert: true }, ...sampleChildren(props.inputId, props.colorNames)),
    ),
  );
}

export type PreviewSectionProps = TokensPreviewProps & {
  id: string;
  mode: PreviewMode;
  width: PreviewWidth;
  onMode: (mode: PreviewMode) => void;
  onWidth: (width: PreviewWidth) => void;
};

/**
 * The whole preview section as plain markup (no hooks), so a test can walk its tree. With css null it
 * shows the unavailable message and no sample, because a sample with package values would mislead.
 */
export function PreviewSection(props: PreviewSectionProps): ReactNode {
  const headingId = `${props.id}-heading`;
  const inputId = `${props.id}-input`;
  const sampleNoteId = `${props.id}-sample-note`;
  return createElement(
    'section',
    { 'aria-labelledby': headingId, style: SECTION_STYLE },
    createElement('h2', { id: headingId }, 'Preview'),
    createElement(
      'p',
      { style: NOTE_STYLE },
      `Saved draft r${props.revision}. Unsaved edits are not shown.`,
    ),
    props.css === null
      ? createElement(
          'p',
          { role: 'status', style: NOTE_STYLE },
          'Preview is not available. The saved values could not be shown here.',
        )
      : [
          createElement(
            'div',
            { key: 'toggles' },
            PreviewToggles({ mode: props.mode, width: props.width, onMode: props.onMode, onWidth: props.onWidth }),
          ),
          createElement(
            'p',
            { key: 'sample-note', id: sampleNoteId, style: NOTE_STYLE },
            SAMPLE_DESCRIPTION,
          ),
          createElement(
            'div',
            { key: 'frame' },
            PreviewFrame({
              css: props.css,
              scopeClass: props.scopeClass,
              mode: props.mode,
              width: props.width,
              inputId,
              colorNames: props.colorNames,
              describedBy: sampleNoteId,
            }),
          ),
          createElement('p', { key: 'note', style: FRAME_NOTE_STYLE }, 'Width of the sample only. Light and dark change the sample, not the page.'),
        ],
  );
}

/** Preview state (mode and width) lives here. The page keys it by scope, so a scope change resets it. */
export function TokensPreview(props: TokensPreviewProps): ReactNode {
  const [mode, setMode] = useState<PreviewMode>('light');
  const [width, setWidth] = useState<PreviewWidth>(DEFAULT_PREVIEW_WIDTH);
  const id = useId();
  return PreviewSection({ ...props, id, mode, width, onMode: setMode, onWidth: setWidth });
}

function scopeBlock(scope: ContrastScopeView, index: number): ReactNode {
  const headingId = `contrast-scope-${index}`;
  return createElement(
    'section',
    { key: scope.scope, 'aria-labelledby': headingId, style: BLOCK_STYLE },
    createElement('h3', { id: headingId, style: SCOPE_HEADING_STYLE }, scope.label),
    createElement('p', { style: NOTE_STYLE }, scope.status),
    scope.lines.length === 0
      ? null
      : createElement(
          'ul',
          { style: LIST_STYLE },
          ...scope.lines.map((line, lineIndex) => createElement('li', { key: lineIndex }, line)),
        ),
  );
}

/**
 * Contrast card: the four package pairs in light and dark, one block per scope. Failing scopes come first.
 * Each failing line is text with its ratio and verdict; passing checks are not listed one by one.
 */
export function ContrastCard(props: { card: ContrastCardView }): ReactNode {
  return createElement(
    'section',
    { 'aria-labelledby': 'contrast-heading', style: SECTION_STYLE },
    createElement('h2', { id: 'contrast-heading' }, 'Contrast'),
    createElement(
      'p',
      { style: NOTE_STYLE },
      'Each text and UI pair is checked in light and dark. A failing check is written with its ratio and verdict.',
    ),
    ...props.card.scopes.map((scope, index) => scopeBlock(scope, index)),
    props.card.more > 0
      ? createElement('p', { style: NOTE_STYLE }, `${props.card.more} more scopes are not listed.`)
      : null,
  );
}
