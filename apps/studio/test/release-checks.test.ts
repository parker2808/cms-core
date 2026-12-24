import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type CheckProject,
  type ReleaseCheckIssue,
  type ReleaseCheckReport,
  runReleaseChecks,
} from '../src/server/releases/release-checks.ts';
import {
  buildSnapshot,
  DOC_MAX_BYTES,
  type DraftRow,
  RELEASE_MAX_BYTES,
  type Snapshot,
  type SnapshotItem,
} from '../src/server/releases/release-doc.ts';

// Publish checks (S5 P3; design section 2.2 and the section 8 rows). Each row is a mutant test: the
// named guard removed, the row fails. Contrast fixtures are hex greys on the default white surface:
// #787878 is about 4.42:1, #777777 about 4.48:1, #767676 about 4.54:1 (text is body text, 4.5:1).

const BASE_SHARED = { schemaVersion: 1, values: { 'builder-radius': { light: { value: 10, unit: 'px' } } } };
const DARK_OK = '#f1f4f9';

function draft(id: string, scope: string, doc: unknown, revision = 1): DraftRow {
  return { id, kind: 'tokens', scope, key: 'default', doc, revision };
}

function project(key: string, status = 'active', packageVersion: string | null = '0.2.0'): CheckProject {
  return { key, status, packageVersion };
}

function textDoc(light: string, dark: string) {
  return { schemaVersion: 1, values: { 'builder-text': { light, dark } } };
}

function checkDrafts(drafts: DraftRow[], projects: CheckProject[]): ReleaseCheckReport {
  const snapshot = buildSnapshot({
    drafts,
    previousItems: [],
    projects: projects.map(({ key, status }) => ({ key, status })),
  });
  return runReleaseChecks({ snapshot, projects });
}

function item(key: string, sizeBytes: number, scope = 'shared'): SnapshotItem {
  return {
    kind: 'tokens',
    scope,
    key,
    checksum: '0'.repeat(64),
    doc: { schemaVersion: 1, values: {} },
    sizeBytes,
  };
}

function snapshotWith(items: SnapshotItem[], sizeBytes: number): Snapshot {
  return { items, changes: [], problems: [], checksumDrafts: [], itemCount: items.length, sizeBytes };
}

function contrastBlock(report: ReleaseCheckReport, scope: string, mode: 'light' | 'dark') {
  return report.blocking.find(
    (issue): issue is Extract<ReleaseCheckIssue, { code: 'contrast_text' }> =>
      issue.code === 'contrast_text' && issue.scope === scope && issue.mode === mode,
  );
}

function has(issues: ReleaseCheckIssue[], code: ReleaseCheckIssue['code']): boolean {
  return issues.some((issue) => issue.code === code);
}

test('T1: the package defaults alone have no blocking issue, in either mode or for either pair', () => {
  const report = checkDrafts([draft('d-shared', 'shared', BASE_SHARED)], [project('alpha')]);
  assert.deepEqual(report.blocking, []);
  assert.deepEqual(report.warnings, []);
});

test('T2: body text at about 4.42:1 blocks in light (threshold 4.5, a 4.4 check would pass it)', () => {
  const report = checkDrafts([draft('d-alpha', 'alpha', textDoc('#787878', DARK_OK))], [project('alpha')]);
  const issue = contrastBlock(report, 'alpha', 'light');
  assert.ok(issue, 'light block expected');
  assert.equal(issue.pair.fg, 'builder-text');
  assert.ok(issue.ratio >= 4.4 && issue.ratio < 4.5, `fixture ratio ${issue.ratio}`);
});

test('T3: body text at about 4.48:1 blocks (a 4.4 threshold would pass it)', () => {
  const report = checkDrafts([draft('d-alpha', 'alpha', textDoc('#777777', DARK_OK))], [project('alpha')]);
  const issue = contrastBlock(report, 'alpha', 'light');
  assert.ok(issue, 'light block expected');
  assert.ok(issue.ratio >= 4.4 && issue.ratio < 4.5, `fixture ratio ${issue.ratio}`);
});

test('T4: body text at about 4.54:1 passes (a 4.6 threshold would block it)', () => {
  const report = checkDrafts([draft('d-alpha', 'alpha', textDoc('#767676', DARK_OK))], [project('alpha')]);
  assert.equal(contrastBlock(report, 'alpha', 'light'), undefined);
  assert.equal(has(report.blocking, 'contrast_text'), false);
});

test('T5: a dark-mode failure blocks while light passes (mutant: light only)', () => {
  const report = checkDrafts([draft('d-alpha', 'alpha', textDoc('#1b2738', '#787878'))], [project('alpha')]);
  assert.equal(contrastBlock(report, 'alpha', 'light'), undefined);
  assert.ok(contrastBlock(report, 'alpha', 'dark'), 'dark block expected');
});

test('T6: a second active project that fails blocks (mutant: first project only)', () => {
  const report = checkDrafts(
    [draft('d-beta', 'beta', textDoc('#787878', DARK_OK))],
    [project('alpha'), project('beta')],
  );
  assert.equal(contrastBlock(report, 'alpha', 'light'), undefined);
  assert.ok(contrastBlock(report, 'beta', 'light'), 'beta block expected');
});

test('T7: an archived project is not contrast-checked (mutant: archived included)', () => {
  const report = checkDrafts(
    [draft('d-shared', 'shared', BASE_SHARED), draft('d-beta', 'beta', textDoc('#787878', DARK_OK))],
    [project('alpha'), project('beta', 'archived')],
  );
  assert.equal(contrastBlock(report, 'beta', 'light'), undefined);
  assert.deepEqual(report.blocking, []);
});

test('T8: with no active project the shared layer is checked alone (mutant: no fallback)', () => {
  const report = checkDrafts(
    [draft('d-shared', 'shared', textDoc('#787878', DARK_OK))],
    [project('beta', 'archived')],
  );
  assert.ok(contrastBlock(report, 'shared', 'light'), 'shared block expected');
});

test('T9: a merged layer that cannot render is a blocking issue for its scope, not a throw', () => {
  const badShared: SnapshotItem = {
    ...item('default', 40),
    doc: { schemaVersion: 1, values: { 'builder-text': { light: true } } },
  };
  const report = runReleaseChecks({
    snapshot: snapshotWith([badShared], 40),
    projects: [project('alpha')],
  });
  assert.ok(
    report.blocking.some((issue) => issue.code === 'render_failed' && issue.scope === 'alpha'),
    'render_failed for alpha expected',
  );
});

test('T10: an unreadable draft blocks as unparseable_doc and is never a removal', () => {
  const report = checkDrafts([draft('d-alpha', 'alpha', null)], [project('alpha')]);
  assert.ok(
    report.blocking.some(
      (issue) => issue.code === 'unparseable_doc' && issue.scope === 'alpha' && issue.draftId === 'd-alpha',
    ),
  );
  assert.ok(has(report.blocking, 'no_changes'));
});

test('T11: a partly invalid stored value blocks and names the token (mutant: not blocking)', () => {
  const report = checkDrafts(
    [draft('d-shared', 'shared', { schemaVersion: 1, values: { 'builder-text': { light: 'nope' } } })],
    [project('alpha')],
  );
  assert.ok(
    report.blocking.some(
      (issue) =>
        issue.code === 'invalid_value' && issue.scope === 'shared' && issue.names.join() === 'builder-text',
    ),
  );
});

test('T12: orphan names only warn (mutant: orphans block)', () => {
  const report = checkDrafts(
    [draft('d-shared', 'shared', { ...BASE_SHARED, values: { ...BASE_SHARED.values, 'builder-gone': { light: '#ffffff' } } })],
    [project('alpha')],
  );
  assert.deepEqual(report.blocking, []);
  assert.ok(
    report.warnings.some((issue) => issue.code === 'orphan_names' && issue.names.join() === 'builder-gone'),
  );
});

test('T13: a UI pair under 3:1 warns and does not block (mutant: UI pairs block)', () => {
  const focus = { schemaVersion: 1, values: { 'builder-focus': { light: '#c8d6f5', dark: '#b4ccff' } } };
  const report = checkDrafts([draft('d-alpha', 'alpha', focus)], [project('alpha')]);
  assert.deepEqual(report.blocking, []);
  assert.ok(
    report.warnings.some(
      (issue) => issue.code === 'contrast_ui' && issue.mode === 'light' && issue.pair.fg === 'builder-focus',
    ),
  );
});

test('T14: no change blocks (P8-E4); any change clears it', () => {
  assert.ok(has(checkDrafts([], [project('alpha')]).blocking, 'no_changes'));
  assert.equal(has(checkDrafts([draft('d-shared', 'shared', BASE_SHARED)], [project('alpha')]).blocking, 'no_changes'), false);
});

test('T15: a document over 256 KiB blocks; exactly 256 KiB does not (mutant: >=)', () => {
  const atLimit = runReleaseChecks({ snapshot: snapshotWith([item('a', DOC_MAX_BYTES)], DOC_MAX_BYTES), projects: [project('alpha')] });
  assert.equal(has(atLimit.blocking, 'size_doc'), false);
  const over = runReleaseChecks({
    snapshot: snapshotWith([item('a', DOC_MAX_BYTES + 1)], DOC_MAX_BYTES + 1),
    projects: [project('alpha')],
  });
  assert.ok(over.blocking.some((issue) => issue.code === 'size_doc' && issue.limit === DOC_MAX_BYTES));
});

test('T16: a release over 1 MiB blocks and names its three largest items by size; exactly 1 MiB does not', () => {
  // Distinct sizes, given out of order: the largest must be picked by size, not by input order or key.
  const exact = [
    item('d', 262141),
    item('b', 262144),
    item('e', 6),
    item('a', 262142),
    item('c', 262143),
  ]; // sums to exactly RELEASE_MAX_BYTES
  const atLimit = runReleaseChecks({
    snapshot: snapshotWith(exact, RELEASE_MAX_BYTES),
    projects: [project('alpha')],
  });
  assert.equal(has(atLimit.blocking, 'size_release'), false);

  const over = runReleaseChecks({
    snapshot: snapshotWith([...exact, item('f', 1)], RELEASE_MAX_BYTES + 1),
    projects: [project('alpha')],
  });
  const release = over.blocking.find((issue) => issue.code === 'size_release');
  assert.ok(release && release.code === 'size_release');
  assert.deepEqual(
    release.largest.map((largest) => largest.key),
    ['b', 'c', 'a'],
  );
});

test('T17: min_package reads semver: v-prefix, prerelease below release, unparseable below (mutants: string compare, >=, prefix as 0)', () => {
  const cases: [string | null, boolean][] = [
    ['0.2.0', false],
    ['v0.2.0', false],
    ['v1.0.0', false],
    ['0.10.0', false],
    ['0.2.1-rc.1', false],
    ['0.1.9', true],
    ['v0.1.9', true],
    ['0.2.0-rc.1', true],
    ['v0.2.0-beta', true],
    ['latest', true],
    ['0.2', true],
    [null, true],
  ];
  for (const [declared, below] of cases) {
    const report = checkDrafts([draft('d-shared', 'shared', BASE_SHARED)], [project('alpha', 'active', declared)]);
    assert.deepEqual(report.blocking, [], `blocking for ${declared}`);
    assert.equal(
      report.warnings.some((issue) => issue.code === 'min_package'),
      below,
      `min_package warning for ${declared}`,
    );
  }
});

test('T18: a shared failure blocks even when every active project overrides it (mutant: shared checked only with no active project)', () => {
  const report = checkDrafts(
    [
      draft('d-shared', 'shared', textDoc('#787878', DARK_OK)),
      draft('d-alpha', 'alpha', textDoc('#1b2738', DARK_OK)),
      draft('d-beta', 'beta', textDoc('#1b2738', DARK_OK)),
    ],
    [project('alpha'), project('beta')],
  );
  assert.ok(contrastBlock(report, 'shared', 'light'), 'shared block expected');
  assert.equal(contrastBlock(report, 'alpha', 'light'), undefined);
  assert.equal(contrastBlock(report, 'beta', 'light'), undefined);
});

test('T19: a token item with a key other than default blocks as unknown_item (fail closed)', () => {
  const otherKey: DraftRow = { id: 'd-other', kind: 'tokens', scope: 'alpha', key: 'other', doc: BASE_SHARED, revision: 1 };
  const report = checkDrafts([draft('d-shared', 'shared', BASE_SHARED), otherKey], [project('alpha')]);
  assert.ok(
    report.blocking.some(
      (issue) => issue.code === 'unknown_item' && issue.scope === 'alpha' && issue.key === 'other' && issue.kind === 'tokens',
    ),
  );
});

test('T20: a programming error is rethrown, not recorded as render_failed (mutant: catch all)', () => {
  const brokenDoc = {
    schemaVersion: 1,
    get values(): never {
      throw new TypeError('broken getter');
    },
  };
  const snapshot = snapshotWith([{ ...item('default', 40), doc: brokenDoc }], 40);
  assert.throws(() => runReleaseChecks({ snapshot, projects: [project('alpha')] }), TypeError);
});
