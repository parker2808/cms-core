import { type ContrastIssue, type ContrastPair, renderTokenCss } from '@parker2808/cms-core/release';

import type { ContrastCardView, ContrastScopeView, TokensPreviewProps } from '../../client/tokens-preview.ts';
import type { TokenContrastEntry, TokenReadView } from './read-tokens.ts';
import { ratioText, verdictText } from './tokens-screen.ts';

// S4 P17: builds the token preview and the contrast card (src/client/tokens-preview.ts) from the view the
// /tokens page already reads. Pure: no DB, route or React. The renderer is called unchanged; only the
// target class is rewritten, so the sample gets package values plus the layer's overrides, as a host would.
//
// scopeTokenCss fails closed. Any output that is not exactly the renderer's own shapes (the light block, the
// three dark selector forms and the reduced-motion wrapper, each with the scoped class) returns null, and the
// preview then shows "not available" instead of restyling Studio's own chrome.

export const PREVIEW_SCOPE_CLASS = 'studio-token-preview';

const HOST = '.cms-core.cms-core';
const SCOPE_CLASS = /^[a-z][a-z-]*$/;
const REDUCED_MOTION = /@media \(prefers-reduced-motion: reduce\)\{([^{}]*\{[^{}]*\})\}/;
const BLOCK = /([^{}]*)\{[^{}]*\}/g;
const MAX_SCOPES = 50;
const CHECKS_PER_SCOPE_MODE = 2;

/** The selector lists the renderer emits for one scope class: the light block, the three dark forms, and both. */
function allowedSelectors(scopeClass: string): Set<string> {
  const target = `.cms-core.${scopeClass}`;
  const dark = `:where([data-theme=dark]) ${target},.dark ${target}:not([data-theme]),${target}[data-theme=dark]`;
  return new Set([target, dark, `${target},${dark}`]);
}

/**
 * Rewrites the renderer's host selector to the scope class, or returns null. The output must be made only of
 * blocks whose selector list is exactly one of the allowed forms, with at most the reduced-motion wrapper around
 * them. Anything else (an extra rule, `@import`, a trailing `}`, `<`) leaves text behind and fails. The class
 * must be a plain lowercase name (S4 P17 uses the default; S5 U1b uses one class for each side of the sample).
 */
export function scopeTokenCss(css: string, scopeClass: string = PREVIEW_SCOPE_CLASS): string | null {
  if (!SCOPE_CLASS.test(scopeClass)) return null;
  const out = css.replaceAll(HOST, `.cms-core.${scopeClass}`);
  if (out.includes('<')) return null;
  const allowed = allowedSelectors(scopeClass);
  const rest = out
    .replace(REDUCED_MOTION, '$1')
    .replace(BLOCK, (block: string, prelude: string) => (allowed.has(prelude) ? '' : block));
  return rest === '' ? out : null;
}

/** Renders the sample's CSS. A renderer error (a stored value it cannot print) gives null, never a throw. */
function previewCss(view: TokenReadView): string | null {
  try {
    return scopeTokenCss(renderTokenCss(view.resolved, view.schema));
  } catch {
    return null;
  }
}

function modeLines(label: 'Light' | 'Dark', issues: readonly ContrastIssue[]): string[] {
  return issues.map(
    (issue) => `${label}: ${ratioText(issue.ratio)}:1 for ${issue.pair.fg} on ${issue.pair.bg}, ${verdictText(issue)}.`,
  );
}

function entryLines(entry: TokenContrastEntry): string[] {
  return [...modeLines('Light', entry.light), ...modeLines('Dark', entry.dark)];
}

/** Label: "Shared", or the project name with its key, so two projects with one name stay apart. */
function scopeLabel(scope: string, names: readonly PreviewScopeName[]): string {
  if (scope === 'shared') return 'Shared';
  const name = names.find((entry) => entry.key === scope)?.name ?? scope;
  return name === scope ? scope : `${name} (${scope})`;
}

function contrastScope(entry: TokenContrastEntry, checks: number, names: readonly PreviewScopeName[]): ContrastScopeView {
  const lines = entryLines(entry);
  return {
    scope: entry.scope,
    label: scopeLabel(entry.scope, names),
    status: lines.length === 0 ? 'All checks pass' : `${lines.length} of ${checks} checks fail`,
    lines,
  };
}

/** Card order: failing scopes first, the order of the view otherwise (stable). */
function cardOrder(entries: readonly TokenContrastEntry[]): TokenContrastEntry[] {
  return [...entries].sort((a, b) => Number(entryLines(b).length > 0) - Number(entryLines(a).length > 0));
}

/**
 * The project keys the card shows (shared excluded), in card order and at most 50. The page loads names for
 * exactly these keys, so a project beyond the first project page still gets its name (S4 P17 review).
 */
export function previewScopeKeys(view: TokenReadView): string[] {
  return cardOrder(view.contrast)
    .slice(0, MAX_SCOPES)
    .map((entry) => entry.scope)
    .filter((scope) => scope !== 'shared');
}

/** One block per scope, failing scopes first (stable within each group), at most 50 shown, then a count. */
function contrastCard(
  entries: readonly TokenContrastEntry[],
  pairs: readonly ContrastPair[],
  names: readonly PreviewScopeName[],
): ContrastCardView {
  const checks = pairs.length * CHECKS_PER_SCOPE_MODE;
  const ordered = cardOrder(entries).map((entry) => contrastScope(entry, checks, names));
  return { scopes: ordered.slice(0, MAX_SCOPES), more: Math.max(0, ordered.length - MAX_SCOPES) };
}

export type PreviewScopeName = { key: string; name: string };

export type PreviewView = TokensPreviewProps & { contrast: ContrastCardView };

/**
 * The preview and contrast card for the page's view (S4 P17). `css` is null when the sample cannot be scoped;
 * the client then shows no sample. `names` labels project blocks in the contrast card (text only).
 */
export function buildPreviewView(input: {
  view: TokenReadView;
  pairs: readonly ContrastPair[];
  names: readonly PreviewScopeName[];
}): PreviewView {
  const { view } = input;
  return {
    css: previewCss(view),
    scopeClass: PREVIEW_SCOPE_CLASS,
    revision: view.revision,
    colorNames: Object.keys(view.schema).filter((name) => view.schema[name]?.group === 'color'),
    contrast: contrastCard(view.contrast, input.pairs, input.names),
  };
}
