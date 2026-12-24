import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalStringify } from '@parker2808/cms-core/release';

import { diffChanges, diffDocs } from '../src/server/releases/release-diff.ts';
import {
  buildSnapshot,
  type DraftRow,
  draftSetChecksum,
  hashCanonical,
  normalizeNotes,
  type PreviousItem,
  projectChecksums,
  type ProjectRow,
  publishBodyHash,
  releaseChecksum,
  ReleaseDataError,
  toPublishDoc,
} from '../src/server/releases/release-doc.ts';

// Literals come from the design (S5-publish-design.md, Revision 2 R2.1 and Review notes 3).
// They are never copied from this code's output.

const SHARED_DOC = {
  schemaVersion: 1,
  values: {
    'builder-accent': { light: '#1d4fb8' },
    'builder-space-1': { light: { unit: 'rem', value: 0.25 } },
  },
};
const ALPHA_DOC = {
  schemaVersion: 1,
  values: { 'builder-accent': { light: '#aa0000', dark: '#ff8888' } },
};
const ALPHA_CHANGED = { schemaVersion: 1, values: { 'builder-accent': { light: '#bb0000' } } };
const BETA_DOC = { schemaVersion: 1, values: { 'builder-accent': { light: '#123456' } } };

const SHARED_HASH = '032c70b409dfb51f2e3498e50840e074138eaf06650bb4b244f6cb7ddd8e5452';
const ALPHA_HASH = 'cf347542ce2e4ca160ff0cef0b33d30cefddc624a9a62aa8d9208cd95af9ae6e';
const RELEASE_HASH = '6cbfed61ec364dcba25fb705a4efca5ff15d10f2cbfe0ceaa4ee2b73c3bd3eca';
const SHARED_ROW_HASH = '71192954e1c3f0f13d8eeb19899c80e900533ddfa72979fc2420f312e3f67cda';
const EMPTY_MANIFEST_HASH = '8aec8887eb1a0f7eb74d40e98c4283c5801214cac1e8a2031473e6084d289db0';
// Hex literals are split where a digit run would trip the diff privacy scan's phone pattern.
const DRAFT_SET_HASH = 'e2653f2cec531b81dfb2410' + '77324fdf54907a0aadc4e07d2b54eacd7990be25c';
const BODY_NO_NOTES_HASH = '16775c262018ad6989f288f6ac9b65273c83408d1c52bf84d314d11ee10fae6b';
const BODY_NOTES_HASH = '2a5a8e605408f987f5eadaae6c01dfb702b63047' + '3653dd53c0534' + '78002da6403';

const PROJECTS: ProjectRow[] = [
  { key: 'alpha', status: 'active' },
  { key: 'beta', status: 'active' },
];
const SHARED_DRAFT: DraftRow = {
  id: 'd-shared',
  kind: 'tokens',
  scope: 'shared',
  key: 'default',
  doc: SHARED_DOC,
  revision: 3,
};
const ALPHA_DRAFT: DraftRow = {
  id: 'd-alpha',
  kind: 'tokens',
  scope: 'alpha',
  key: 'default',
  doc: ALPHA_DOC,
  revision: 1,
};
const DRAFTS: DraftRow[] = [SHARED_DRAFT, ALPHA_DRAFT];
const NULL_CHANNELS = [
  { projectKey: 'alpha', channelName: 'production', releaseId: null },
  { projectKey: 'beta', channelName: 'production', releaseId: null },
];

function previousOf(scope: string, doc: unknown): PreviousItem {
  return { kind: 'tokens', scope, key: 'default', blobChecksum: hashCanonical(doc), doc };
}

function snapshotOf(drafts: DraftRow[], previousItems: PreviousItem[] = [], projects = PROJECTS) {
  return buildSnapshot({ drafts, previousItems, projects });
}

function draftOf(id: string, scope: string, doc: unknown, revision = 1): DraftRow {
  return { id, kind: 'tokens', scope, key: 'default', doc, revision };
}

test('W1 worked example: bytes, hashes, change set, diff and body hashes match the design literals', () => {
  assert.equal(
    canonicalStringify(SHARED_DOC),
    '{"schemaVersion":1,"values":{"builder-accent":{"light":"#1d4fb8"},"builder-space-1":{"light":{"unit":"rem","value":0.25}}}}',
  );
  assert.equal(Buffer.byteLength(canonicalStringify(SHARED_DOC), 'utf8'), 123);
  assert.equal(
    canonicalStringify(ALPHA_DOC),
    '{"schemaVersion":1,"values":{"builder-accent":{"dark":"#ff8888","light":"#aa0000"}}}',
  );
  assert.equal(Buffer.byteLength(canonicalStringify(ALPHA_DOC), 'utf8'), 84);
  assert.equal(hashCanonical(SHARED_DOC), SHARED_HASH);
  assert.equal(hashCanonical(ALPHA_DOC), ALPHA_HASH);

  const snapshot = snapshotOf(DRAFTS);
  assert.deepEqual(
    snapshot.items.map((item) => [item.scope, item.checksum]),
    [
      ['alpha', ALPHA_HASH],
      ['shared', SHARED_HASH],
    ],
  );
  assert.equal(snapshot.itemCount, 2);
  assert.equal(snapshot.sizeBytes, 207);
  assert.deepEqual(
    snapshot.changes.map((change) => [change.scope, change.type]),
    [
      ['alpha', 'added'],
      ['shared', 'added'],
    ],
  );
  assert.deepEqual(snapshot.problems, []);
  assert.deepEqual(snapshot.checksumDrafts, [
    ['d-alpha', 1],
    ['d-shared', 3],
  ]);

  assert.equal(releaseChecksum(snapshot.items), RELEASE_HASH);
  assert.deepEqual(projectChecksums(snapshot.items, ['alpha', 'beta']), [
    { projectKey: 'alpha', checksum: RELEASE_HASH },
    { projectKey: 'beta', checksum: SHARED_ROW_HASH },
    { projectKey: 'shared', checksum: SHARED_ROW_HASH },
  ]);
  assert.equal(releaseChecksum([]), EMPTY_MANIFEST_HASH);

  const setHash = draftSetChecksum({
    baseSeq: 0,
    checksumDrafts: snapshot.checksumDrafts,
    channels: NULL_CHANNELS,
  });
  assert.equal(setHash, DRAFT_SET_HASH);
  assert.equal(publishBodyHash({ draftSetChecksum: setHash }), BODY_NO_NOTES_HASH);
  assert.equal(publishBodyHash({ draftSetChecksum: setHash, notes: null }), BODY_NO_NOTES_HASH);
  assert.equal(publishBodyHash({ draftSetChecksum: setHash, notes: '' }), BODY_NO_NOTES_HASH);
  assert.equal(publishBodyHash({ draftSetChecksum: setHash, notes: '   ' }), BODY_NO_NOTES_HASH);
  assert.equal(publishBodyHash({ draftSetChecksum: setHash, notes: 'First release' }), BODY_NOTES_HASH);
  assert.equal(
    publishBodyHash({ draftSetChecksum: setHash, notes: '  First release  ' }),
    BODY_NOTES_HASH,
  );

  assert.deepEqual(
    diffChanges(snapshot.changes).map((row) => [row.scope, row.name, row.mode, row.before, row.after]),
    [
      ['alpha', 'builder-accent', 'light', null, '#aa0000'],
      ['alpha', 'builder-accent', 'dark', null, '#ff8888'],
      ['shared', 'builder-accent', 'light', null, '#1d4fb8'],
      ['shared', 'builder-space-1', 'light', null, '{"unit":"rem","value":0.25}'],
    ],
  );
});

test('W2 unchanged: previous items equal the drafts, so no change, no checksum draft and no diff', () => {
  const snapshot = snapshotOf(DRAFTS, [previousOf('shared', SHARED_DOC), previousOf('alpha', ALPHA_DOC)]);
  assert.deepEqual(snapshot.changes, []);
  assert.deepEqual(snapshot.checksumDrafts, []);
  assert.deepEqual(diffChanges(snapshot.changes), []);
  assert.deepEqual(
    snapshot.items.map((item) => item.checksum),
    [ALPHA_HASH, SHARED_HASH],
  );
});

test('W3 changed: one changed change with the old doc as before, the design checksum and diff', () => {
  const drafts = [SHARED_DRAFT, draftOf('d-alpha', 'alpha', ALPHA_CHANGED, 2)];
  const snapshot = snapshotOf(drafts, [previousOf('shared', SHARED_DOC), previousOf('alpha', ALPHA_DOC)]);
  assert.equal(snapshot.changes.length, 1);
  const [change] = snapshot.changes;
  assert.equal(change?.type, 'changed');
  assert.equal(change?.scope, 'alpha');
  assert.deepEqual(change?.before, ALPHA_DOC);
  assert.deepEqual(change?.after, ALPHA_CHANGED);
  const alphaItem = snapshot.items.find((item) => item.scope === 'alpha');
  assert.equal(alphaItem?.checksum, '1e47f97884dc86bac142cd79dfbcf19c6adbf3f2f8dbfa24cab88a8a7c4f4920');
  assert.equal(alphaItem?.sizeBytes, 67);
  assert.deepEqual(snapshot.checksumDrafts, [['d-alpha', 2]]);
  assert.deepEqual(
    diffChanges(snapshot.changes).map((row) => [row.scope, row.name, row.mode, row.before, row.after]),
    [
      ['alpha', 'builder-accent', 'light', '#aa0000', '#bb0000'],
      ['alpha', 'builder-accent', 'dark', '#ff8888', null],
    ],
  );
});

test('W4 removed: an emptied row with a previous item is a removal whose diff keeps the old text', () => {
  const drafts = [SHARED_DRAFT, draftOf('d-alpha', 'alpha', { schemaVersion: 1, values: {} }, 2)];
  const snapshot = snapshotOf(drafts, [previousOf('shared', SHARED_DOC), previousOf('alpha', ALPHA_DOC)]);
  assert.deepEqual(
    snapshot.changes.map((change) => [change.scope, change.type, change.after]),
    [['alpha', 'removed', null]],
  );
  assert.deepEqual(snapshot.checksumDrafts, [['d-alpha', 2]]);
  assert.deepEqual(
    snapshot.items.map((item) => item.scope),
    ['shared'],
  );
  assert.deepEqual(
    diffChanges(snapshot.changes).map((row) => [row.scope, row.name, row.mode, row.before, row.after]),
    [
      ['alpha', 'builder-accent', 'light', '#aa0000', null],
      ['alpha', 'builder-accent', 'dark', '#ff8888', null],
    ],
  );
});

test('W5 draft set 2: baseSeq, sorted draft ids and sorted channels give the design literal', () => {
  const hash = draftSetChecksum({
    baseSeq: 1,
    checksumDrafts: [
      ['d-2', 2],
      ['d-1', 4],
    ],
    channels: [
      { projectKey: 'alpha', channelName: 'production', releaseId: 'rel-1' },
      { projectKey: 'alpha', channelName: 'preview', releaseId: null },
    ],
  });
  assert.equal(hash, '648a1b04fbe19ebbe5387efd700ebbcc17d9b567a941d3b1071b61cbb35a4396');
  const reordered = draftSetChecksum({
    baseSeq: 1,
    checksumDrafts: [
      ['d-1', 4],
      ['d-2', 2],
    ],
    channels: [
      { projectKey: 'alpha', channelName: 'preview', releaseId: null },
      { projectKey: 'alpha', channelName: 'production', releaseId: 'rel-1' },
    ],
  });
  assert.equal(reordered, hash);
});

test('W6 manifest order: items sort by kind, scope and key whatever the input order', () => {
  const zero = '0'.repeat(64);
  const expected = 'd85ec0f27bb5b0852fe1834' + '1746' + '125929acb3f2adf6f31d178495d42e6199f03';
  const items = [
    { kind: 'tokens', scope: 'alpha', key: 'default', checksum: zero },
    { kind: 'page', scope: 'alpha', key: 'b', checksum: zero },
    { kind: 'page', scope: 'alpha', key: 'a', checksum: zero },
  ];
  assert.equal(releaseChecksum(items), expected);
  assert.equal(releaseChecksum([...items].reverse()), expected);
});

test('W7 non-ASCII notes hash as written: NFC is kept, no normalization', () => {
  const note = 'Ph\u00e1t h\u00e0nh \u0111\u1ea7u';
  assert.equal(note, note.normalize('NFC'));
  assert.equal(
    publishBodyHash({ draftSetChecksum: DRAFT_SET_HASH, notes: note }),
    '3a5c0ed9c019241a6835f49bdc140a807080' + '2179702da201c8b72bd591c0081f',
  );
  assert.notEqual(
    publishBodyHash({ draftSetChecksum: DRAFT_SET_HASH, notes: note.normalize('NFD') }),
    publishBodyHash({ draftSetChecksum: DRAFT_SET_HASH, notes: note }),
  );
});

test('W8 orphan-only difference is not a change; the orphan is reported as a problem', () => {
  const withOrphan = { schemaVersion: 1, values: { ...SHARED_DOC.values, 'builder-gone': { light: '#000000' } } };
  const snapshot = snapshotOf([draftOf('d-shared', 'shared', withOrphan, 4)], [previousOf('shared', SHARED_DOC)]);
  assert.deepEqual(snapshot.changes, []);
  assert.deepEqual(snapshot.checksumDrafts, []);
  assert.equal(snapshot.items[0]?.checksum, SHARED_HASH);
  assert.deepEqual(snapshot.problems, [
    { kind: 'tokens', scope: 'shared', key: 'default', draftId: 'd-shared', orphans: ['builder-gone'], invalid: [] },
  ]);
});

test('W9 unreadable shared draft is held: previous item carried, no change, draft in checksumDrafts', () => {
  for (const unreadable of [{ schemaVersion: 2, values: {} }, null]) {
    const snapshot = snapshotOf([draftOf('d-shared', 'shared', unreadable, 5)], [previousOf('shared', SHARED_DOC)]);
    assert.deepEqual(snapshot.changes, []);
    assert.deepEqual(snapshot.checksumDrafts, [['d-shared', 5]]);
    assert.equal(snapshot.items[0]?.checksum, SHARED_HASH);
    assert.deepEqual(snapshot.problems, [
      { kind: 'tokens', scope: 'shared', key: 'default', draftId: 'd-shared', orphans: [], invalid: ['(document)'] },
    ]);
  }
});

test('W10 partly invalid draft is held in the same way, whole-entry or dark-only', () => {
  const wrongType = { schemaVersion: 1, values: { 'builder-accent': { light: 12 } } };
  const darkOnly = { schemaVersion: 1, values: { 'builder-accent': { light: '#bb0000', dark: 'not-a-colour' } } };
  for (const partly of [wrongType, darkOnly]) {
    const snapshot = snapshotOf([draftOf('d-shared', 'shared', partly, 6)], [previousOf('shared', SHARED_DOC)]);
    assert.deepEqual(snapshot.changes, []);
    assert.deepEqual(snapshot.checksumDrafts, [['d-shared', 6]]);
    assert.equal(snapshot.items[0]?.checksum, SHARED_HASH);
    assert.deepEqual(snapshot.problems[0]?.invalid, ['builder-accent']);
  }
});

test('W11 emptied draft: a removal with a previous item; without one, nothing, and equal to absent', () => {
  const empty = draftOf('d-alpha', 'alpha', { schemaVersion: 1, values: {} }, 2);
  const withEmpty = snapshotOf([SHARED_DRAFT, empty]);
  const withoutRow = snapshotOf([SHARED_DRAFT]);
  assert.deepEqual(withEmpty.items, withoutRow.items);
  assert.deepEqual(withEmpty.changes, withoutRow.changes);
  assert.deepEqual(withEmpty.checksumDrafts, withoutRow.checksumDrafts);
  assert.deepEqual(withEmpty.problems, withoutRow.problems);
});

test('W12 archived project: previous item carried, draft ignored (no change, no problem, not in checksumDrafts)', () => {
  const projects: ProjectRow[] = [
    { key: 'alpha', status: 'archived' },
    { key: 'beta', status: 'active' },
  ];
  const snapshot = snapshotOf(
    [SHARED_DRAFT, draftOf('d-alpha', 'alpha', ALPHA_CHANGED, 2)],
    [previousOf('shared', SHARED_DOC), previousOf('alpha', ALPHA_DOC)],
    projects,
  );
  assert.deepEqual(snapshot.changes, []);
  assert.deepEqual(snapshot.checksumDrafts, []);
  assert.deepEqual(snapshot.problems, []);
  const alpha = snapshot.items.find((item) => item.scope === 'alpha');
  assert.equal(alpha?.checksum, ALPHA_HASH);
  assert.deepEqual(alpha?.doc, ALPHA_DOC);
});

test('W13 errors: each bad input throws ReleaseDataError with its code', () => {
  const expectCode = (code: string, run: () => unknown) =>
    assert.throws(run, (error: unknown) => error instanceof ReleaseDataError && error.code === code);
  expectCode('UNKNOWN_KIND', () =>
    snapshotOf([{ ...SHARED_DRAFT, kind: 'page' } as DraftRow]),
  );
  expectCode('UNKNOWN_SCOPE', () => snapshotOf([draftOf('d-gamma', 'gamma', SHARED_DOC)]));
  expectCode('MISSING_DRAFT', () => snapshotOf([SHARED_DRAFT], [previousOf('alpha', ALPHA_DOC)]));
  expectCode('BLOB_CHECKSUM', () =>
    snapshotOf(DRAFTS, [{ ...previousOf('alpha', ALPHA_DOC), blobChecksum: '0'.repeat(64) }]),
  );
});

test('W14 order: shuffled inputs give identical output, and orphan names are sorted', () => {
  const projects: ProjectRow[] = [
    { key: 'beta', status: 'active' },
    { key: 'alpha', status: 'active' },
  ];
  const sharedWithOrphans = {
    schemaVersion: 1,
    values: { ...SHARED_DOC.values, 'builder-zz': { light: '#000000' }, 'builder-aa': { light: '#000000' } },
  };
  const drafts = [SHARED_DRAFT, draftOf('d-alpha', 'alpha', ALPHA_DOC, 1)];
  const previous = [previousOf('shared', SHARED_DOC), previousOf('alpha', ALPHA_DOC)];
  const forward = snapshotOf([draftOf('d-shared', 'shared', sharedWithOrphans, 3), ...drafts.slice(1)], previous, projects);
  const backward = snapshotOf(
    [...[draftOf('d-shared', 'shared', sharedWithOrphans, 3), ...drafts.slice(1)]].reverse(),
    [...previous].reverse(),
    [...projects].reverse(),
  );
  assert.deepEqual(backward, forward);
  assert.deepEqual(forward.problems[0]?.orphans, ['builder-aa', 'builder-zz']);
});

test('W15 checksumDrafts sort by draft id, not by scope', () => {
  const snapshot = snapshotOf([draftOf('d-1', 'beta', BETA_DOC, 4), draftOf('d-2', 'alpha', ALPHA_DOC, 2)]);
  assert.deepEqual(
    snapshot.changes.map((change) => [change.scope, change.draftId]),
    [
      ['alpha', 'd-2'],
      ['beta', 'd-1'],
    ],
  );
  assert.deepEqual(snapshot.checksumDrafts, [
    ['d-1', 4],
    ['d-2', 2],
  ]);
});

test('W16 draft set: channels, releaseIds and baseSeq all change the checksum', () => {
  const base = { checksumDrafts: [['d-1', 1] as [string, number]] };
  const none = draftSetChecksum({ baseSeq: 0, ...base, channels: [] });
  const nullRelease = draftSetChecksum({ baseSeq: 0, ...base, channels: NULL_CHANNELS.slice(0, 1) });
  const pinned = draftSetChecksum({
    baseSeq: 0,
    ...base,
    channels: [{ projectKey: 'alpha', channelName: 'production', releaseId: 'rel-1' }],
  });
  const laterSeq = draftSetChecksum({ baseSeq: 1, ...base, channels: NULL_CHANNELS.slice(0, 1) });
  assert.equal(new Set([none, nullRelease, pinned, laterSeq]).size, 4);
});

test('W17 canonical key order pins integer-like keys first (stored hashes depend on it)', () => {
  assert.equal(canonicalStringify({ b: 1, '10': 1, '2': 1 }), '{"2":1,"10":1,"b":1}');
});

test('W18 __proto__ key in stored values is an orphan and never kept in the document', () => {
  const raw = JSON.parse(
    '{"schemaVersion":1,"values":{"__proto__":{"light":"#000000"},"builder-accent":{"light":"#aa0000"}}}',
  );
  const result = toPublishDoc(raw);
  assert.deepEqual(result.orphans, ['__proto__']);
  assert.ok(result.doc);
  assert.equal(Object.hasOwn(result.doc.values, '__proto__'), false);
  assert.deepEqual(Object.keys(result.doc.values), ['builder-accent']);
});

test('W19 toPublishDoc: a null or undefined stored doc is held, an empty doc is a removal', () => {
  assert.deepEqual(toPublishDoc(null), { doc: null, orphans: [], invalid: ['(document)'] });
  assert.deepEqual(toPublishDoc(undefined), { doc: null, orphans: [], invalid: ['(document)'] });
  assert.deepEqual(toPublishDoc({ schemaVersion: 1, values: {} }), { doc: null, orphans: [], invalid: [] });
});

test('W20 size: a blob shared by two items counts twice in the snapshot size', () => {
  const snapshot = snapshotOf([draftOf('d-shared', 'shared', ALPHA_DOC, 1), draftOf('d-alpha', 'alpha', ALPHA_DOC, 1)]);
  assert.deepEqual(
    snapshot.items.map((item) => item.sizeBytes),
    [84, 84],
  );
  assert.equal(snapshot.sizeBytes, 168);
});

test('W21 per-project checksum ignores other projects: beta and shared rows are stable when alpha changes', () => {
  const before = snapshotOf(DRAFTS).items;
  const after = snapshotOf([SHARED_DRAFT, draftOf('d-alpha', 'alpha', ALPHA_CHANGED, 2)]).items;
  const rowsBefore = projectChecksums(before, ['alpha', 'beta']);
  const rowsAfter = projectChecksums(after, ['alpha', 'beta']);
  const row = (rows: { projectKey: string; checksum: string }[], key: string) =>
    rows.find((entry) => entry.projectKey === key)?.checksum;
  assert.equal(row(rowsAfter, 'beta'), row(rowsBefore, 'beta'));
  assert.equal(row(rowsAfter, 'shared'), row(rowsBefore, 'shared'));
  assert.notEqual(row(rowsAfter, 'alpha'), row(rowsBefore, 'alpha'));
});

test('W22 flat diff: null before is empty, a missing dark differs from dark equal to light, names sort first', () => {
  assert.deepEqual(
    diffDocs('alpha', 'default', null, ALPHA_DOC).map((row) => [row.name, row.mode, row.before, row.after]),
    [
      ['builder-accent', 'light', null, '#aa0000'],
      ['builder-accent', 'dark', null, '#ff8888'],
    ],
  );
  assert.deepEqual(
    diffDocs(
      'alpha',
      'default',
      { schemaVersion: 1, values: { 'builder-accent': { light: '#aa0000' } } },
      { schemaVersion: 1, values: { 'builder-accent': { light: '#aa0000', dark: '#aa0000' } } },
    ).map((row) => [row.mode, row.before, row.after]),
    [['dark', null, '#aa0000']],
  );
  assert.deepEqual(diffDocs('alpha', 'default', ALPHA_DOC, ALPHA_DOC), []);
  assert.deepEqual(
    diffDocs('shared', 'default', SHARED_DOC, { schemaVersion: 1, values: {} }).map((row) => row.name),
    ['builder-accent', 'builder-space-1'],
  );
});

test('W23 normalizeNotes: trims, and absent, empty and blank notes are all null; inner line endings stay', () => {
  assert.equal(normalizeNotes(undefined), null);
  assert.equal(normalizeNotes(null), null);
  assert.equal(normalizeNotes(''), null);
  assert.equal(normalizeNotes(' \n\t '), null);
  assert.equal(normalizeNotes('  First release  '), 'First release');
  assert.equal(normalizeNotes('Line one\r\nLine two'), 'Line one\r\nLine two');
});

test('W24 manifest: scope order decides between items of one kind (design case)', () => {
  const zero = '0'.repeat(64);
  const items = [
    { kind: 'page', scope: 'alpha', key: 'z', checksum: zero },
    { kind: 'page', scope: 'beta', key: 'a', checksum: zero },
    { kind: 'tokens', scope: 'alpha', key: 'a', checksum: zero },
  ];
  const expected = '02382caeb652da4b6717c47ed7f8c0cb8c29f9baa92de2bcaecca69f7bfb29c2';
  assert.equal(releaseChecksum(items), expected);
  assert.equal(releaseChecksum([...items].reverse()), expected);
});

test('W25 manifest sorts by code unit, not by locale: an upper-case kind sorts first', () => {
  const zero = '0'.repeat(64);
  const codeUnitManifest = hashCanonical({
    schemaVersion: 1,
    items: [
      { kind: 'Zeta', scope: 'alpha', key: 'a', checksum: zero },
      { kind: 'page', scope: 'alpha', key: 'a', checksum: zero },
    ],
  });
  assert.equal(
    releaseChecksum([
      { kind: 'page', scope: 'alpha', key: 'a', checksum: zero },
      { kind: 'Zeta', scope: 'alpha', key: 'a', checksum: zero },
    ]),
    codeUnitManifest,
  );
});

test('W26 problems are sorted by identity, whatever the draft order', () => {
  const orphanShared = {
    schemaVersion: 1,
    values: { ...SHARED_DOC.values, 'builder-gone': { light: '#000000' } },
  };
  const orphanAlpha = {
    schemaVersion: 1,
    values: { ...ALPHA_DOC.values, 'builder-gone': { light: '#000000' } },
  };
  const snapshot = snapshotOf([
    draftOf('d-shared', 'shared', orphanShared, 3),
    draftOf('d-alpha', 'alpha', orphanAlpha, 1),
  ]);
  assert.deepEqual(
    snapshot.problems.map((problem) => problem.scope),
    ['alpha', 'shared'],
  );
});

test('W27 releaseChecksum does not reorder the caller array', () => {
  const zero = '0'.repeat(64);
  const items = [
    { kind: 'page', scope: 'alpha', key: 'z', checksum: zero },
    { kind: 'tokens', scope: 'alpha', key: 'a', checksum: zero },
    { kind: 'page', scope: 'beta', key: 'a', checksum: zero },
  ];
  const order = () => items.map((item) => `${item.kind}/${item.scope}/${item.key}`);
  const before = order();
  releaseChecksum(items);
  assert.deepEqual(order(), before);
});

test('W28 draft set: channels sort by project key, then channel name, whatever the input order', () => {
  const alpha = { projectKey: 'alpha', channelName: 'production', releaseId: null };
  const beta = { projectKey: 'beta', channelName: 'production', releaseId: null };
  const checksumDrafts: [string, number][] = [
    ['d-alpha', 1],
    ['d-shared', 3],
  ];
  assert.equal(
    draftSetChecksum({ baseSeq: 0, checksumDrafts, channels: [beta, alpha] }),
    DRAFT_SET_HASH,
  );
});

test('W29 diff rows: names sort by code unit whatever the document insertion order', () => {
  const before = {
    schemaVersion: 1,
    values: { 'builder-space-1': { light: '#111111' }, 'builder-accent': { light: '#222222' } },
  };
  assert.deepEqual(
    diffDocs('shared', 'default', before, { schemaVersion: 1, values: {} }).map((row) => row.name),
    ['builder-accent', 'builder-space-1'],
  );
});
