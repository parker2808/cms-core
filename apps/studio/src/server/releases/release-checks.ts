import {
  type ContrastPair,
  isMinPackageGreater,
  renderTokenCss,
  type ResolvedMode,
  resolveTokens,
  type TokenSetDoc,
} from '@parker2808/cms-core/release';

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
// - With no active project, the shared layer alone is checked for contrast and rendering.
// - A project with no declared packageVersion is warned, as one below MIN_PACKAGE.
// - Archived projects are not contrast-checked (they are not edited) but are version-checked,
//   because they keep being served.

export const LARGEST_ITEMS = 3;

export type CheckMode = ResolvedMode;

export type CheckProject = { key: string; status: string; packageVersion: string | null };

export type CheckLargestItem = { kind: string; scope: string; key: string; sizeBytes: number };

export type ReleaseCheckInput = { snapshot: Snapshot; projects: readonly CheckProject[] };

export type ReleaseCheckIssue =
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

// Token documents of the snapshot, by scope. Only the token layer exists in S5.
function tokenDocsByScope(items: readonly SnapshotItem[]): Map<string, unknown> {
  const docs = new Map<string, unknown>();
  for (const item of items) {
    if (item.kind === TOKEN_DRAFT_KIND && item.key === TOKEN_DRAFT_KEY) docs.set(item.scope, item.doc);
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

// Each active project's merged tokens (shared under the project override) are rendered and checked.
// Rendering throwing, for any reason, is a blocking issue for that scope.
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
  const scopes = active.length > 0 ? active.map((project) => project.key) : [SHARED_SCOPE];

  for (const scope of scopes) {
    const projectDoc = scope === SHARED_SCOPE ? undefined : asDoc(docs.get(scope));
    let contrast: ReturnType<typeof contrastByMode>;
    try {
      const resolved = resolveTokens(sharedDoc, projectDoc);
      renderTokenCss(resolved);
      contrast = contrastByMode(resolved);
    } catch {
      blocking.push({ code: 'render_failed', scope });
      continue;
    }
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

export function runReleaseChecks(input: ReleaseCheckInput): ReleaseCheckReport {
  const { snapshot } = input;
  const blocking: ReleaseCheckIssue[] = [];
  const warnings: ReleaseCheckIssue[] = [];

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
    if (project.packageVersion === null || isMinPackageGreater(MIN_PACKAGE, project.packageVersion)) {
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
