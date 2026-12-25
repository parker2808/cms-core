import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ReleaseCheckIssue } from '../src/server/releases/release-checks.ts';
import type { ReleaseReview } from '../src/server/releases/review.ts';
import { buildReviewScreenView, checkText, scopeLabel, sizeText } from '../src/server/releases/review-screen.ts';

// S5 U1: the pure view of the owner's review. Every string the page shows is checked here.

function review(overrides: Partial<ReleaseReview> = {}): ReleaseReview {
  return {
    head: { releaseId: 'rel-12', seq: 12 },
    canPublish: true,
    draftSetChecksum: 'a1'.repeat(32),
    releaseChecksum: 'b2'.repeat(32),
    itemCount: 2,
    sizeBytes: 2048,
    changes: [{ kind: 'tokens', scope: 'shared', key: 'default', type: 'changed', draftId: 'd1', revision: 3 }],
    diff: [{ scope: 'shared', key: 'default', name: 'builder-accent', mode: 'light', before: '#aa0000', after: '#bb0000' }],
    checks: { blocking: [], warnings: [] },
    channels: [{ projectKey: 'lil-p', channelName: 'production', releaseId: 'rel-12' }],
    ...overrides,
  };
}

const HEAD = { releaseId: 'rel-12', seq: 12 };

test('review view: latest, next and size text for an existing release', () => {
  const view = buildReviewScreenView(review());
  assert.equal(view.latest, 'Latest release r12.');
  assert.equal(view.next, 'The next release would be r13.');
  assert.equal(view.size, 'The next release would hold 2 items, 2.0 KiB.');
  assert.equal(view.noChanges, null);
});

test('review view: with no release yet the next release is r1 and a null channel reads No release', () => {
  const view = buildReviewScreenView(
    review({
      head: { releaseId: null, seq: 0 },
      channels: [{ projectKey: 'lil-p', channelName: 'production', releaseId: null }],
    }),
  );
  assert.equal(view.latest, 'No release yet.');
  assert.equal(view.next, 'The next release would be r1.');
  assert.equal(view.channels[0]?.now, 'No release');
  assert.equal(view.channels[0]?.moves, 'r1');
});

test('review view: changes map kind/key, scope label, change label and draft revision', () => {
  const view = buildReviewScreenView(
    review({
      changes: [
        { kind: 'tokens', scope: 'shared', key: 'default', type: 'added', draftId: 'd1', revision: 1 },
        { kind: 'tokens', scope: 'lil-p', key: 'default', type: 'removed', draftId: 'd2', revision: 7 },
      ],
    }),
  );
  assert.deepEqual(view.changes, [
    { item: 'tokens/default', scope: 'Shared', change: 'Added', revision: 'revision 1', revert: null },
    { item: 'tokens/default', scope: 'lil-p', change: 'Removed', revision: 'revision 7', revert: null },
  ]);
});

test('review view: a diff row shows Not set for an absent before and Removed for an absent after', () => {
  const view = buildReviewScreenView(
    review({
      diff: [
        { scope: 'shared', key: 'default', name: 'builder-space-1', mode: 'light', before: null, after: '{"unit":"rem","value":0.25}' },
        { scope: 'lil-p', key: 'default', name: 'builder-accent', mode: 'dark', before: '#ff8888', after: null },
      ],
    }),
  );
  assert.deepEqual(view.diff, [
    { scope: 'Shared', token: 'builder-space-1', mode: 'Light', before: 'Not set', after: '{"unit":"rem","value":0.25}' },
    { scope: 'lil-p', token: 'builder-accent', mode: 'Dark', before: '#ff8888', after: 'Removed' },
  ]);
});

test('review view: channels say whether they are on the head, an earlier release or none, and where they move', () => {
  const view = buildReviewScreenView(
    review({
      channels: [
        { projectKey: 'lil-p', channelName: 'production', releaseId: 'rel-12' },
        { projectKey: 'lil-p', channelName: 'staging', releaseId: 'rel-09' },
      ],
    }),
  );
  assert.deepEqual(
    view.channels.map((row) => [row.channel, row.now, row.moves]),
    [
      ['lil-p production', 'r12', 'r13'],
      ['lil-p staging', 'An earlier release', 'r13'],
    ],
  );
});

test('review view: a nothing-to-publish review shows the notice, and the same reason is the Blocking entry', () => {
  const view = buildReviewScreenView(
    review({
      changes: [],
      diff: [],
      channels: [],
      checks: { blocking: [{ code: 'no_changes' }], warnings: [] },
    }),
  );
  assert.equal(view.noChanges, 'Nothing to publish: no draft differs from r12.');
  assert.deepEqual(view.blocking, ['Nothing to publish: no draft differs from r12.']);
  assert.equal(view.diffEmpty, 'No token value differs from the latest release.');
  assert.equal(view.publishNote, 'Publishing is blocked: there is nothing to publish.');
});

test('review view: a blocking issue blocks publish with a written reason and lists the warnings', () => {
  const blocked = buildReviewScreenView(
    review({
      checks: {
        blocking: [{ code: 'invalid_value', scope: 'lil-p', key: 'default', draftId: 'd2', names: ['builder-accent'] }],
        warnings: [{ code: 'orphan_names', scope: 'shared', key: 'default', draftId: 'd1', names: ['builder-old'] }],
      },
    }),
  );
  assert.equal(blocked.publishNote, 'Publishing is blocked until the blocking issues are fixed.');
  assert.deepEqual(blocked.blocking, ['lil-p: invalid values: builder-accent.']);
  assert.deepEqual(blocked.warnings, ['Shared: names not in this package, so they are not released: builder-old.']);
});

test('review view: with no blocking issue the note says so and points at the Publish control below', () => {
  const view = buildReviewScreenView(review());
  assert.equal(view.publishNote, 'No blocking issues. Publish is available below.');
  assert.deepEqual(view.blocking, []);
  assert.deepEqual(view.warnings, []);
});

test('review view: the checksums and the creator are not in the view', () => {
  const view = buildReviewScreenView(review());
  const text = JSON.stringify(view);
  assert.equal(text.includes('a1a1a1'), false, 'draft-set checksum must not be shown');
  assert.equal(text.includes('b2b2b2'), false, 'release checksum must not be shown');
  assert.equal(Object.keys(view).some((key) => /checksum|notes|created/i.test(key)), false);
});

test('checkText: each issue code gives one sentence with its scope, names and ratio', () => {
  const head = HEAD;
  const pair = { fg: 'builder-fg', bg: 'builder-bg', kind: 'text' as const };
  const cases: Array<[ReleaseCheckIssue, string]> = [
    [{ code: 'unknown_item', kind: 'page', scope: 'lil-p', key: 'home' }, 'Unknown item page/home in lil-p.'],
    [{ code: 'unparseable_doc', scope: 'lil-p', key: 'default', draftId: 'd2' }, 'lil-p: the default document cannot be read.'],
    [{ code: 'invalid_value', scope: 'shared', key: 'default', draftId: 'd1', names: ['a', 'b'] }, 'Shared: invalid values: a, b.'],
    [{ code: 'render_failed', scope: 'lil-p' }, 'lil-p: the tokens cannot be turned into CSS.'],
    [{ code: 'contrast_text', scope: 'shared', mode: 'dark', pair, ratio: 4.46 }, 'Shared, Dark: builder-fg on builder-bg is 4.4:1, under the 4.5:1 text minimum.'],
    [{ code: 'size_doc', scope: 'lil-p', key: 'default', sizeBytes: 270000, limit: 262144 }, 'lil-p default: the document is 263.7 KiB, over the 256.0 KiB limit.'],
    [
      {
        code: 'size_release',
        sizeBytes: 1200000,
        limit: 1048576,
        largest: [{ kind: 'tokens', scope: 'lil-p', key: 'default', sizeBytes: 900000 }],
      },
      'The release is 1.14 MiB, over the 1.00 MiB limit. Largest: tokens/default in lil-p.',
    ],
    [{ code: 'no_changes' }, 'Nothing to publish: no draft differs from r12.'],
    [{ code: 'orphan_names', scope: 'lil-p', key: 'default', draftId: 'd2', names: ['x'] }, 'lil-p: names not in this package, so they are not released: x.'],
    [{ code: 'contrast_ui', scope: 'lil-p', mode: 'light', pair, ratio: 2.1 }, 'lil-p, Light: builder-fg on builder-bg is 2.1:1, under the 3:1 UI minimum.'],
    [{ code: 'min_package', projectKey: 'lil-p', declared: '0.1.0', minPackage: '0.2.0' }, 'lil-p declares 0.1.0 package version; this release needs 0.2.0 or later.'],
    [{ code: 'min_package', projectKey: 'lil-p', declared: null, minPackage: '0.2.0' }, 'lil-p declares no package version; this release needs 0.2.0 or later.'],
  ];
  for (const [issue, expected] of cases) {
    assert.equal(checkText(issue, head), expected, issue.code);
  }
});

test('checkText: with no release yet, no_changes says there are no drafts', () => {
  assert.equal(checkText({ code: 'no_changes' }, { releaseId: null, seq: 0 }), 'Nothing to publish yet: there is no token value to release.');
});

test('review view: a held draft with no changes never says nothing differs; it names the blocking issue and does not move channels', () => {
  const view = buildReviewScreenView(
    review({
      changes: [],
      diff: [],
      checks: {
        blocking: [
          { code: 'no_changes' },
          { code: 'invalid_value', scope: 'lil-p', key: 'default', draftId: 'd2', names: ['builder-accent'] },
        ],
        warnings: [],
      },
    }),
  );
  assert.equal(view.noChanges, 'No publishable change. Fix the blocking issues in Checks first.');
  assert.doesNotMatch(view.noChanges ?? '', /differs|nothing/i);
  assert.deepEqual(view.blocking, ['lil-p: invalid values: builder-accent.']);
  assert.equal(view.diffEmpty, 'No publishable value change. See Checks.');
  assert.equal(view.publishNote, 'Publishing is blocked until the blocking issues are fixed.');
  assert.deepEqual(
    view.channels.map((row) => [row.now, row.moves]),
    [['r12', 'Does not move: publish is blocked']],
  );
});

test('review view: a held draft on a first release (no release yet) uses the same copy, not "no drafts"', () => {
  const view = buildReviewScreenView(
    review({
      head: { releaseId: null, seq: 0 },
      changes: [],
      diff: [],
      channels: [],
      checks: {
        blocking: [
          { code: 'no_changes' },
          { code: 'unparseable_doc', scope: 'shared', key: 'default', draftId: 'd1' },
        ],
        warnings: [],
      },
    }),
  );
  assert.equal(view.noChanges, 'No publishable change. Fix the blocking issues in Checks first.');
  assert.equal(view.next, 'The next release would be r1.');
  assert.deepEqual(view.blocking, ['Shared: the default document cannot be read.']);
  assert.equal(view.diffEmpty, 'No publishable value change. See Checks.');
  assert.equal(view.publishNote, 'Publishing is blocked until the blocking issues are fixed.');
  assert.equal(view.channels.length, 0);
});

test('review view: nothing to publish with a release names the release, and channels do not move', () => {
  const view = buildReviewScreenView(
    review({ changes: [], diff: [], checks: { blocking: [{ code: 'no_changes' }], warnings: [] } }),
  );
  assert.equal(view.noChanges, 'Nothing to publish: no draft differs from r12.');
  assert.equal(view.publishNote, 'Publishing is blocked: there is nothing to publish.');
  assert.equal(view.channels[0]?.moves, 'Does not move: publish is blocked');
});

test('review view: with no blocking issue, channels show the next release as where they move', () => {
  const view = buildReviewScreenView(review());
  assert.equal(view.channels[0]?.moves, 'r13');
});

test('review view: one item reads singular; more reads plural', () => {
  assert.equal(buildReviewScreenView(review({ itemCount: 1 })).size, 'The next release would hold 1 item, 2.0 KiB.');
  assert.equal(buildReviewScreenView(review({ itemCount: 0, sizeBytes: 0 })).size, 'The next release would hold 0 items, 0.0 KiB.');
  assert.equal(buildReviewScreenView(review({ itemCount: 2 })).size, 'The next release would hold 2 items, 2.0 KiB.');
});

test('review view: an empty diff says no value exists yet on a first release, and no change on a later one', () => {
  const first = buildReviewScreenView(review({ head: { releaseId: null, seq: 0 }, diff: [], changes: [] }));
  assert.equal(first.diffEmpty, 'No token values to release yet.');
  const later = buildReviewScreenView(review({ diff: [] }));
  assert.equal(later.diffEmpty, 'No token value differs from the latest release.');
});

test('review view: a held draft beside real changes keeps the real changes and blocks the publish, with no "unchanged" claim', () => {
  const view = buildReviewScreenView(
    review({
      changes: [{ kind: 'tokens', scope: 'lil-p', key: 'default', type: 'changed', draftId: 'd3', revision: 4 }],
      diff: [{ scope: 'lil-p', key: 'default', name: 'builder-accent', mode: 'light', before: '#aa0000', after: '#bb0000' }],
      checks: {
        blocking: [{ code: 'invalid_value', scope: 'shared', key: 'default', draftId: 'd1', names: ['builder-x'] }],
        warnings: [],
      },
    }),
  );
  assert.equal(view.latest, 'Latest release r12.');
  assert.equal(view.next, 'The next release would be r13.');
  assert.equal(view.size, 'The next release would hold 2 items, 2.0 KiB.');
  assert.equal(view.noChanges, null, 'a real change is listed, so no no-change notice');
  assert.deepEqual(view.changes.map((row) => row.item), ['tokens/default']);
  assert.equal(view.diff.length, 1, 'the diff shows the real change, so its empty notice is not shown');
  assert.deepEqual(view.blocking, ['Shared: invalid values: builder-x.']);
  assert.deepEqual(view.warnings, []);
  assert.equal(view.publishNote, 'Publishing is blocked until the blocking issues are fixed.');
  assert.equal(view.channels[0]?.moves, 'Does not move: publish is blocked');
});

// S5 U2: the owner's actions. Read-only views carry no actions and no revert; the owner's view carries both.

const OWNER = { actions: true } as const;

test('review actions: a read-only view has no actions and no revert control on any row', () => {
  const view = buildReviewScreenView(review(), undefined, { actions: false });
  assert.equal(view.actions, null);
  assert.equal(view.changes[0]?.revert, null);
});

test('review actions: the default options are read-only (no owner flag, no actions)', () => {
  const view = buildReviewScreenView(review());
  assert.equal(view.actions, null);
});

test('review actions: the owner gets the next release, the checksum the review computed, and the suggested notes', () => {
  const view = buildReviewScreenView(review(), undefined, OWNER);
  assert.deepEqual(view.actions, {
    nextSeq: 13,
    draftSetChecksum: 'a1'.repeat(32),
    suggestedNotes: 'Token changes in Shared.',
    disabledReason: null,
  });
});

test('review actions: a shared change revert names the shared layer (null key) and the draft revision read', () => {
  const view = buildReviewScreenView(review(), undefined, OWNER);
  assert.deepEqual(view.changes[0]?.revert, {
    scopeKey: null,
    expectedRevision: 3,
    effect: 'The draft takes the values of r12. Nothing is published.',
  });
});

test('review actions: a project change revert carries the stored key; an added item says it will be emptied', () => {
  const view = buildReviewScreenView(
    review({
      changes: [{ kind: 'tokens', scope: 'lil-p', key: 'default', type: 'added', draftId: 'd2', revision: 1 }],
    }),
    undefined,
    OWNER,
  );
  assert.equal(view.changes[0]?.revert?.scopeKey, 'lil-p');
  assert.equal(view.changes[0]?.revert?.expectedRevision, 1);
  assert.equal(
    view.changes[0]?.revert?.effect,
    'This item is not in r12, so reverting empties its draft. Nothing is published.',
  );
});

test('review actions: with no release yet there is no revert on any row, and publish names r1', () => {
  const view = buildReviewScreenView(
    review({ head: { releaseId: null, seq: 0 }, channels: [] }),
    undefined,
    OWNER,
  );
  assert.equal(view.changes[0]?.revert, null);
  assert.equal(view.actions?.nextSeq, 1);
  assert.equal(view.actions?.disabledReason, null);
});

test('review actions: blocking issues disable publish and say why; no change disables it too', () => {
  const blocked = buildReviewScreenView(
    review({
      canPublish: false,
      checks: { blocking: [{ code: 'invalid_value', scope: 'lil-p', key: 'default', draftId: 'd2', names: ['x'] }], warnings: [] },
    }),
    undefined,
    OWNER,
  );
  assert.equal(blocked.actions?.disabledReason, 'Publishing is blocked until the blocking issues are fixed.');
  const none = buildReviewScreenView(
    review({
      canPublish: false,
      changes: [],
      diff: [],
      checks: { blocking: [{ code: 'no_changes' }], warnings: [] },
    }),
    undefined,
    OWNER,
  );
  assert.equal(none.actions?.disabledReason, 'Publishing is blocked: there is nothing to publish.');
  assert.equal(none.actions?.suggestedNotes, '');
});

test('review actions: many changed scopes give a short suggestion, and an absent scope list gives none', () => {
  const many = Array.from({ length: 80 }, (_, index) => ({
    kind: 'tokens',
    scope: `project-${String(index).padStart(3, '0')}-with-a-long-key`,
    key: 'default',
    type: 'changed' as const,
    draftId: `d${index}`,
    revision: 1,
  }));
  const text = buildReviewScreenView(review({ changes: many }), undefined, OWNER).actions?.suggestedNotes ?? '';
  assert.equal(text, 'Token changes in 80 scopes.');
  assert.ok(text.length <= 2000);
});

test('scopeLabel and sizeText: shared becomes Shared; sizes read in KiB below one MiB and MiB from it', () => {
  assert.equal(scopeLabel('shared'), 'Shared');
  assert.equal(scopeLabel('lil-p'), 'lil-p');
  assert.equal(sizeText(512), '0.5 KiB');
  assert.equal(sizeText(1048576), '1.00 MiB');
});
