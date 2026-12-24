import {
  type ContrastPair,
  renderTokenCss,
  type ResolvedMode,
  resolveTokens,
  TokenCssSafetyError,
  type TokenSetDoc,
} from '@parker2808/cms-core/release';
import { ZodError } from 'zod';

import { SHARED_SCOPE, TOKEN_DRAFT_KEY, TOKEN_DRAFT_KIND } from '../tokens/read-tokens.ts';
import { contrastByMode, DOCUMENT_INVALID } from '../tokens/token-doc.ts';
import {
  compareText,
  DOC_MAX_BYTES,
  MIN_PACKAGE,
  RELEASE_MAX_BYTES,
  type Snapshot,
  type SnapshotItem,
} from './release-doc.ts';

// Publish checks for Part 8 (S5 P3; design section 2.2). Pure: no DB, route or React import.
// Review and publish call this one function, so they cannot disagree. Blocking issues stop a
// publish; warnings are shown and do not.
//
// Decisions the design left open (fail-closed, Part 8 of studio-v2):
// - Contrast and rendering are checked for the shared layer alone and for each active project's
//   merged tokens. The shared layer is checked even when every active project overrides it,
//   because a shared-only delivery and a future project still get it.
// - An item, change or problem that is not a token document of key `default` blocks.
// - A project with no declared packageVersion, or one that is not a plain semver, is warned.
// - Archived projects are not contrast-checked (they are not edited) but are version-checked,
//   because they keep being served.

export const LARGEST_ITEMS = 3;

export type CheckMode = ResolvedMode;

export type CheckProject = { key: string; status: string; packageVersion: string | null };

export type CheckLargestItem = { kind: string; scope: string; key: string; sizeBytes: number };

export type ReleaseCheckInput = { snapshot: Snapshot; projects: readonly CheckProject[] };

export type ReleaseCheckIssue =
  | { code: 'unknown_item'; kind: string; scope: string; key: string }
  | { code: 'unparseable_doc'; scope: string; key: string; draftId: string }
  | { code: 'invalid_value'; scope: string; key: string; draftId: string; names: string[] }
  | { code: 'render_failed'; scope: string }
  | { code: 'contrast_text'; scope: string; mode: CheckMode; pair: ContrastPair; ratio: number }
  | { code: 'size_doc'; scope: string; key: string; sizeBytes: number; limit: number }
  | { code: 'size_release'; sizeBytes: number; limit: number; largest: CheckLargestItem[] }
  | { code: 'no_changes' }
  | { code: 'orphan_names'; scope: string; key: string; draftId: string; names: string[] }
  | { code: 'contrast_ui'; scope: string; mode: CheckMode; pair: ContrastPair; ratio: number }
  | { code: 'min_package'; projectKey: string; declared: string | null; minPackage: string };

export type ReleaseCheckReport = {
  blocking: ReleaseCheckIssue[];
  warnings: ReleaseCheckIssue[];
};

function asDoc(value: unknown): TokenSetDoc | undefined {
  return value === undefined || value === null ? undefined : (value as TokenSetDoc);
}

function isTokenDefault(kind: string, key: string): boolean {
  return kind === TOKEN_DRAFT_KIND && key === TOKEN_DRAFT_KEY;
}

// Token documents of the snapshot, by scope. Only the token layer, key `default`, exists in S5;
// anything else blocks in runReleaseChecks.
function tokenDocsByScope(items: readonly SnapshotItem[]): Map<string, unknown> {
  const docs = new Map<string, unknown>();
  for (const item of items) {
    if (isTokenDefault(item.kind, item.key)) docs.set(item.scope, item.doc);
  }
  return docs;
}

function largestItems(items: readonly SnapshotItem[]): CheckLargestItem[] {
  return [...items]
    .sort(
      (a, b) =>
        b.sizeBytes - a.sizeBytes ||
        compareText(a.kind, b.kind) ||
        compareText(a.scope, b.scope) ||
        compareText(a.key, b.key),
    )
    .slice(0, LARGEST_ITEMS)
    .map(({ kind, scope, key, sizeBytes }) => ({ kind, scope, key, sizeBytes }));
}

// The failures a stored document can cause: zod rejects its shape, or the CSS printer refuses a
// value. Anything else is a programming error and is rethrown, never recorded as an issue.
function isRenderFailure(error: unknown): boolean {
  return error instanceof ZodError || error instanceof TokenCssSafetyError;
}

// The shared layer, then each active project's merged tokens (shared under the project override),
// are resolved, rendered and contrast-checked. The cause of a render failure is not recorded.
function contrastFindings(
  input: ReleaseCheckInput,
  blocking: ReleaseCheckIssue[],
  warnings: ReleaseCheckIssue[],
): void {
  const docs = tokenDocsByScope(input.snapshot.items);
  const sharedDoc = asDoc(docs.get(SHARED_SCOPE));
  const active = input.projects
    .filter((project) => project.status === 'active')
    .sort((a, b) => compareText(a.key, b.key));
  const scopes = [SHARED_SCOPE, ...active.map((project) => project.key)];

  for (const scope of scopes) {
    const projectDoc = scope === SHARED_SCOPE ? undefined : asDoc(docs.get(scope));
    let resolved: ReturnType<typeof resolveTokens>;
    try {
      resolved = resolveTokens(sharedDoc, projectDoc);
      renderTokenCss(resolved);
    } catch (error) {
      if (!isRenderFailure(error)) throw error;
      blocking.push({ code: 'render_failed', scope });
      continue;
    }
    const contrast = contrastByMode(resolved);
    for (const mode of ['light', 'dark'] as const) {
      for (const issue of contrast[mode]) {
        if (issue.severity === 'block') {
          blocking.push({ code: 'contrast_text', scope, mode, pair: issue.pair, ratio: issue.ratio });
        } else {
          warnings.push({ code: 'contrast_ui', scope, mode, pair: issue.pair, ratio: issue.ratio });
        }
      }
    }
  }
}

// Plain semver: an optional leading `v`, three numbers, an optional prerelease, and optional
// build metadata (ignored for precedence).
const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

function parseVersion(version: string): { core: [number, number, number]; prerelease: boolean } | null {
  const match = VERSION_RE.exec(version);
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] !== undefined,
  };
}

// True when a project's declared version is below MIN_PACKAGE. Missing or unparseable versions are
// below (fail closed). A prerelease of the minimum core is below the release (0.2.0-rc.1 < 0.2.0).
export function isBelowMinPackage(declared: string | null): boolean {
  const min = parseVersion(MIN_PACKAGE);
  if (min === null) throw new Error('MIN_PACKAGE is not a plain semver version');
  if (declared === null) return true;
  const parsed = parseVersion(declared);
  if (parsed === null) return true;
  for (let index = 0; index < 3; index += 1) {
    const delta = (parsed.core[index] ?? 0) - (min.core[index] ?? 0);
    if (delta !== 0) return delta < 0;
  }
  return parsed.prerelease;
}

export function runReleaseChecks(input: ReleaseCheckInput): ReleaseCheckReport {
  const { snapshot } = input;
  const blocking: ReleaseCheckIssue[] = [];
  const warnings: ReleaseCheckIssue[] = [];

  // A token document of any other key or kind is not one this release knows how to publish.
  const unknown = new Map<string, ReleaseCheckIssue>();
  for (const row of [...snapshot.items, ...snapshot.changes, ...snapshot.problems]) {
    if (isTokenDefault(row.kind, row.key)) continue;
    const id = JSON.stringify([row.kind, row.scope, row.key]);
    if (!unknown.has(id)) {
      unknown.set(id, { code: 'unknown_item', kind: row.kind, scope: row.scope, key: row.key });
    }
  }
  blocking.push(...unknown.values());

  // A held draft (unreadable or partly invalid) blocks; orphan names only warn (P8-E7).
  for (const problem of snapshot.problems) {
    const { scope, key, draftId } = problem;
    if (problem.invalid.includes(DOCUMENT_INVALID)) {
      blocking.push({ code: 'unparseable_doc', scope, key, draftId });
    }
    const names = problem.invalid.filter((name) => name !== DOCUMENT_INVALID);
    if (names.length > 0) blocking.push({ code: 'invalid_value', scope, key, draftId, names });
    if (problem.orphans.length > 0) {
      warnings.push({ code: 'orphan_names', scope, key, draftId, names: problem.orphans });
    }
  }

  for (const item of snapshot.items) {
    if (item.sizeBytes > DOC_MAX_BYTES) {
      blocking.push({
        code: 'size_doc',
        scope: item.scope,
        key: item.key,
        sizeBytes: item.sizeBytes,
        limit: DOC_MAX_BYTES,
      });
    }
  }
  if (snapshot.sizeBytes > RELEASE_MAX_BYTES) {
    blocking.push({
      code: 'size_release',
      sizeBytes: snapshot.sizeBytes,
      limit: RELEASE_MAX_BYTES,
      largest: largestItems(snapshot.items),
    });
  }

  if (snapshot.changes.length === 0) blocking.push({ code: 'no_changes' });

  contrastFindings(input, blocking, warnings);

  for (const project of [...input.projects].sort((a, b) => compareText(a.key, b.key))) {
    if (isBelowMinPackage(project.packageVersion)) {
      warnings.push({
        code: 'min_package',
        projectKey: project.key,
        declared: project.packageVersion,
        minPackage: MIN_PACKAGE,
      });
    }
  }

  return { blocking, warnings };
}
