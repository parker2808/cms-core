import {
  type ContrastIssue,
  type ContrastPair,
  TOKEN_GROUPS,
  type TokenGroup,
  type TokenValue,
} from '@parker2808/cms-core/release';

import type { TokenGroupChipView, TokenRowView, TokenScopeTabView, TokensScreenView } from '../../client/tokens-table.ts';
import { type Actor, type AuthenticatedActor, can } from '../auth/policy.ts';
import { projectKeySchema } from '../projects/project-validation.ts';
import { PROJECT_PAGE_SIZE } from '../projects/read-projects.ts';
import type { TokenProjectMeta, TokenReadTarget, TokenReadView } from './read-tokens.ts';

// S4 P13a: builds the plain view the tokens screen renders (src/client/tokens-table.ts), and decides what
// the /tokens request does before any token row is read. Pure: no DB, no route, no React.
// S4 P13b: the no-changes notice never covers a layer with orphan or invalid stored values; lock reasons,
// the Review note and the orphan names are text; the project's name comes from readTokenProjectMeta.
// Dark and light sources follow resolveTokens: project dark, project light, shared dark, shared light,
// package dark. A layer that holds only a light value supplies the dark value as "uses light".

const GROUP_LABEL: Record<TokenGroup, string> = {
  color: 'Color',
  typography: 'Typography',
  spacing: 'Spacing',
  radius: 'Radius',
  shadow: 'Shadow',
  motion: 'Motion',
};

const MODES = ['light', 'dark'] as const;
type Mode = (typeof MODES)[number];

/** Chooses the group from the query string. Unknown or repeated values fall back to color. */
export function parseTokenGroup(raw: unknown): TokenGroup {
  return typeof raw === 'string' && (TOKEN_GROUPS as readonly string[]).includes(raw) ? (raw as TokenGroup) : 'color';
}

/**
 * What the /tokens request does, decided before any token row is read (S4 P13a).
 * - No session: redirect to login, with the expired reason only when a session cookie exists.
 * - A scope that is not one string (repeated or array) or not `shared` or a project key: not found.
 * - No scope and no shared access (a member with no assignment): the no-assignment panel.
 * - Otherwise a read. The service still refuses a project the actor may not see with NOT_FOUND.
 */
export type TokensRequest =
  | { kind: 'redirect'; to: '/login' | '/login?reason=expired' }
  | { kind: 'no-assignment' }
  | { kind: 'not-found' }
  | { kind: 'read'; actor: AuthenticatedActor; target: TokenReadTarget };

export function decideTokensRequest(input: { actor: Actor; hasSessionCookie: boolean; scope: unknown }): TokensRequest {
  const { actor } = input;
  if (actor === null) {
    return { kind: 'redirect', to: input.hasSessionCookie ? '/login?reason=expired' : '/login' };
  }
  if (input.scope !== undefined && typeof input.scope !== 'string') return { kind: 'not-found' };
  if (input.scope === undefined) {
    if (!can(actor, 'project.read', { scope: 'shared' })) return { kind: 'no-assignment' };
    return { kind: 'read', actor, target: { scope: 'shared' } };
  }
  if (input.scope === 'shared') {
    if (!can(actor, 'project.read', { scope: 'shared' })) return { kind: 'not-found' };
    return { kind: 'read', actor, target: { scope: 'shared' } };
  }
  const key = projectKeySchema.safeParse(input.scope);
  if (!key.success) return { kind: 'not-found' };
  return { kind: 'read', actor, target: { scope: 'project', key: key.data } };
}

type LengthLike = { value: number; unit: 'px' | 'rem' };

function formatLength(length: LengthLike): string {
  return `${length.value}${length.unit}`;
}

/** Text for a stored value. Colours and font stack names are already text; durations are whole ms. */
export function formatTokenValue(value: TokenValue): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return `${value}ms`;
  if ('unit' in value) return formatLength(value);
  return [
    formatLength(value.offsetX),
    formatLength(value.offsetY),
    formatLength(value.blur),
    formatLength(value.spread),
    value.color,
  ].join(' ');
}

/** Ratio text, cut (not rounded) to one decimal so a failing ratio never reads as the threshold. */
export function ratioText(ratio: number): string {
  return (Math.floor(ratio * 10) / 10).toFixed(1);
}

/** Verdict text for one failing check (S4 P17 reuses it in the preview's contrast card). */
export function verdictText(issue: ContrastIssue): string {
  return issue.severity === 'block' ? 'blocks publish (needs 4.5:1)' : 'UI warning (needs 3:1)';
}

type ModeIssues = Record<Mode, readonly ContrastIssue[]>;

/** One line per check this token takes part in, per mode. A passing check says so; the ratio is not computed here. */
export function contrastLines(name: string, pairs: readonly ContrastPair[], issues: ModeIssues): string[] {
  const lines: string[] = [];
  for (const pair of pairs) {
    if (pair.fg !== name && pair.bg !== name) continue;
    const other = pair.fg === name ? pair.bg : pair.fg;
    for (const mode of MODES) {
      const label = mode === 'light' ? 'Light' : 'Dark';
      const issue = issues[mode].find((item) => item.pair.fg === pair.fg && item.pair.bg === pair.bg);
      lines.push(
        issue
          ? `${label}: ${ratioText(issue.ratio)}:1 with ${other}, ${verdictText(issue)}`
          : `${label}: passes with ${other}`,
      );
    }
  }
  return lines.length > 0 ? lines : ['Not in a contrast check'];
}

type Layer = { light?: TokenValue; dark?: TokenValue };

/** Where a token's light and dark values come from, as the release resolves them. */
export function sourcesFor(
  name: string,
  override: Record<string, Layer | undefined>,
  shared: Record<string, Layer | undefined>,
): { light: string; dark: string } {
  const project = override[name];
  const base = shared[name];
  const light = project?.light !== undefined ? 'override' : base?.light !== undefined ? 'shared' : 'package';
  const dark =
    project?.dark !== undefined
      ? 'override'
      : project?.light !== undefined
        ? 'uses light'
        : base?.dark !== undefined
          ? 'shared'
          : base?.light !== undefined
            ? 'uses light'
            : 'package';
  return { light, dark };
}

export type TokensScreenInput = {
  view: TokenReadView;
  group: TokenGroup;
  /** Active projects the actor may read, in key order (listProjects). */
  projects: readonly { key: string; name: string }[];
  /** True when more projects exist than the tab list shows. */
  projectsTruncated: boolean;
  /** Contrast pairs from the package (CONTRAST_PAIRS). */
  pairs: readonly ContrastPair[];
  /** True for the workspace owner. Owner-only actions then read "arrives with publishing", not "owner only". */
  isOwner: boolean;
  /** Project view: name, archived state and edit permission (readTokenProjectMeta). Null for shared. */
  project: TokenProjectMeta | null;
};

const PROJECT_TAB_NOTICE = `Only the first ${PROJECT_PAGE_SIZE} projects are listed as tabs.`;
// The sanitizer's marker for a malformed stored document (token-doc.ts DOCUMENT_INVALID). It is not a name.
const DOCUMENT_MARKER = '(document)';

function countWord(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Notice for a layer whose stored document holds only values that do not apply: orphan names, invalid
 * values, or a malformed document (S4 P13b review note). It never says "No changes", because the layer
 * does hold stored data, and that data is not used.
 */
export function unusedLayerNotice(view: Pick<TokenReadView, 'orphans' | 'invalid'>, isShared: boolean): string {
  const invalidValues = view.invalid.filter((name) => name !== DOCUMENT_MARKER);
  const parts: string[] = [];
  if (view.orphans.length > 0) parts.push(countWord(view.orphans.length, 'orphan name', 'orphan names'));
  if (invalidValues.length > 0) parts.push(countWord(invalidValues.length, 'invalid value', 'invalid values'));
  const lead = parts.length > 0
    ? `This layer holds only stored values that are not released: ${parts.join(' and ')}.`
    : 'This layer holds only stored values that are not released.';
  const malformed = view.invalid.includes(DOCUMENT_MARKER) ? ' The stored document is malformed.' : '';
  const fallback = isShared
    ? 'Every token follows the package defaults.'
    : 'The shared values, or the package defaults where shared has none, apply.';
  return `Nothing here is used. ${lead}${malformed} ${fallback}`;
}

/**
 * Lock reason for a layer that cannot be changed here, as text (WF-4.1 and WF-4.2 states), or null.
 * Shared needs the owner. A project is archived (overrides read only) or needs an editor.
 */
export function lockNotice(input: Pick<TokensScreenInput, 'isOwner' | 'project'>, isShared: boolean): string | null {
  if (isShared) return input.isOwner ? null : 'Locked. Needs owner permission.';
  if (input.project === null) return null;
  if (input.project.archived) return 'Archived. Overrides are read only.';
  return input.project.canEdit ? null : 'Locked. Needs editor permission.';
}

/** Builds the screen view for one scope and one group. Authorization happened in readTokens already. */
export function buildTokensScreenView(input: TokensScreenInput): TokensScreenView {
  const { view, group, pairs, projects } = input;
  const schema = view.schema;
  const isShared = view.scope === 'shared';
  const scopeLabel = isShared
    ? 'Shared'
    : (input.project?.name ?? projects.find((project) => project.key === view.scope)?.name ?? view.scope);

  const contrast = view.contrast.find((entry) => entry.scope === view.scope);
  const issues: ModeIssues = contrast ? { light: contrast.light, dark: contrast.dark } : { light: [], dark: [] };

  const sharedValues: Record<string, Layer | undefined> = view.shared.values;
  const overrideValues: Record<string, Layer | undefined> = view.override?.values ?? {};
  const edited = isShared ? sharedValues : overrideValues;
  const layerHasValues = Object.keys(edited).length > 0;
  const layerHasStored = view.orphans.length > 0 || view.invalid.length > 0;
  const noChanges = layerHasValues
    ? null
    : layerHasStored
      ? unusedLayerNotice(view, isShared)
      : isShared
        ? 'No changes. Every token follows the package defaults.'
        : 'No overrides. This project uses the shared values, or the package defaults where shared has none.';

  const rows: TokenRowView[] = [];
  for (const name of Object.keys(schema)) {
    const entry = schema[name];
    const resolved = view.resolved[name];
    if (entry === undefined || entry.group !== group || resolved === undefined) continue;
    const sources = sourcesFor(name, overrideValues, sharedValues);
    const light = formatTokenValue(resolved.light);
    const dark = sources.dark === 'uses light' ? '(uses light)' : formatTokenValue(resolved.dark);

    // Shared layer on its own (package where shared has no value), for the comparison column.
    const packageValue = view.packageDefaults[name];
    const sharedEntry = sharedValues[name];
    const sharedLight = sharedEntry?.light ?? packageValue?.light;
    const sharedDark = sharedEntry?.dark ?? sharedEntry?.light ?? packageValue?.dark;
    // Same wording as the Dark column: a shared layer with only a light value takes its dark from light.
    const sharedUsesLight = sharedEntry?.light !== undefined && sharedEntry.dark === undefined;
    const sharedPair =
      sharedLight === undefined || sharedDark === undefined || isShared
        ? null
        : {
            light: formatTokenValue(sharedLight),
            dark: sharedUsesLight ? '(uses light)' : formatTokenValue(sharedDark),
          };
    const overridden = !isShared && overrideValues[name] !== undefined;
    const sameAsShared =
      overridden && sharedLight !== undefined && sharedDark !== undefined &&
      light === formatTokenValue(sharedLight) && formatTokenValue(resolved.dark) === formatTokenValue(sharedDark)
        ? 'Same as shared'
        : null;

    // A stored value of this name that failed validation is not used. The row says so, in text.
    const invalidHere = view.invalid.includes(name) ? ' Stored value is not valid, so it is not used.' : '';
    rows.push({
      name,
      light,
      dark,
      source: `Light: ${sources.light}. Dark: ${sources.dark}.${invalidHere}`,
      contrast: contrastLines(name, pairs, issues),
      overridden,
      sharedLight: sharedPair?.light ?? '',
      sharedDark: sharedPair?.dark ?? '',
      sameAsShared,
    });
  }

  const tokenCounts = new Map<TokenGroup, number>();
  for (const name of Object.keys(schema)) {
    const tokenGroup = schema[name]?.group;
    if (tokenGroup !== undefined) tokenCounts.set(tokenGroup, (tokenCounts.get(tokenGroup) ?? 0) + 1);
  }
  const issueCounts = new Map<TokenGroup, number>();
  for (const mode of MODES) {
    for (const issue of issues[mode]) {
      const issueGroup = schema[issue.pair.fg]?.group;
      if (issueGroup !== undefined) issueCounts.set(issueGroup, (issueCounts.get(issueGroup) ?? 0) + 1);
    }
  }

  const groups: TokenGroupChipView[] = TOKEN_GROUPS.map((tokenGroup) => {
    const issueCount = issueCounts.get(tokenGroup) ?? 0;
    return {
      key: tokenGroup,
      label: `${GROUP_LABEL[tokenGroup]} (${tokenCounts.get(tokenGroup) ?? 0})`,
      href: groupHref(view.scope, isShared, tokenGroup),
      current: tokenGroup === group,
      contrastNote: issueCount === 0 ? null : `${issueCount} contrast ${issueCount === 1 ? 'issue' : 'issues'}`,
    };
  });

  const tabs: TokenScopeTabView[] = [{ key: 'shared', label: 'Shared', href: '/tokens', current: isShared }];
  for (const project of projects) {
    tabs.push({
      key: project.key,
      label: project.name,
      href: scopeHref(project.key),
      current: view.scope === project.key,
    });
  }
  // A project past the first 25 or archived is not in the listed tabs, so its tab carries its name too.
  if (!isShared && !projects.some((project) => project.key === view.scope)) {
    tabs.push({ key: view.scope, label: scopeLabel, href: scopeHref(view.scope), current: true });
  }

  return {
    tableName: `${GROUP_LABEL[group]} tokens, ${scopeLabel}`,
    noChanges,
    lock: lockNotice(input, isShared),
    reviewNote: input.isOwner ? 'arrives with publishing' : 'owner only',
    orphanNames: [...view.orphans],
    tabs,
    tabsNotice: input.projectsTruncated ? PROJECT_TAB_NOTICE : null,
    groups,
    showShared: !isShared,
    rows,
  };
}

function scopeHref(key: string): string {
  return `/tokens?${new URLSearchParams({ scope: key }).toString()}`;
}

function groupHref(scope: string, isShared: boolean, group: TokenGroup): string {
  const params = new URLSearchParams();
  if (!isShared) params.set('scope', scope);
  params.set('group', group);
  return `/tokens?${params.toString()}`;
}
