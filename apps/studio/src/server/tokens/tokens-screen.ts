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
import type { TokenReadTarget, TokenReadView } from './read-tokens.ts';

// S4 P13a: builds the plain view the tokens screen renders (src/client/tokens-table.ts), and decides what
// the /tokens request does before any token row is read. Pure: no DB, no route, no React.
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

function verdictText(issue: ContrastIssue): string {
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
};

const PROJECT_TAB_NOTICE = `Only the first ${PROJECT_PAGE_SIZE} projects are listed as tabs.`;

/** Builds the screen view for one scope and one group. Authorization happened in readTokens already. */
export function buildTokensScreenView(input: TokensScreenInput): TokensScreenView {
  const { view, group, pairs, projects } = input;
  const schema = view.schema;
  const isShared = view.scope === 'shared';
  const scopeLabel = isShared ? 'Shared' : (projects.find((project) => project.key === view.scope)?.name ?? view.scope);

  const contrast = view.contrast.find((entry) => entry.scope === view.scope);
  const issues: ModeIssues = contrast ? { light: contrast.light, dark: contrast.dark } : { light: [], dark: [] };

  const sharedValues: Record<string, Layer | undefined> = view.shared.values;
  const overrideValues: Record<string, Layer | undefined> = view.override?.values ?? {};
  const edited = isShared ? sharedValues : overrideValues;
  const noChanges =
    Object.keys(edited).length === 0
      ? isShared
        ? 'No changes. Every token follows the package defaults.'
        : 'No overrides. This project uses the shared values, or the package defaults where shared has none.'
      : null;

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

    rows.push({
      name,
      light,
      dark,
      source: `Light: ${sources.light}. Dark: ${sources.dark}.`,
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
  if (!isShared && !projects.some((project) => project.key === view.scope)) {
    tabs.push({ key: view.scope, label: view.scope, href: scopeHref(view.scope), current: true });
  }

  return {
    tableName: `${GROUP_LABEL[group]} tokens, ${scopeLabel}`,
    noChanges,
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
