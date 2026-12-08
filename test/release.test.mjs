import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';

import {
  computeReleaseChecksum,
  CONTRAST_PAIRS,
  contrastReport,
  listBuilderTokenNamesFromThemeCss,
  readPackageTokenDefaults,
  readRelease,
  ReleaseReadError,
  renderTokenCss,
  resolveTokens,
  TOKEN_SCHEMA,
  TokenCssSafetyError,
} from '../dist/release.js';

const themeSource = readFileSync(
  new URL('../src/theme/theme.css', import.meta.url),
  'utf8',
);

function envelope(overrides = {}) {
  const base = {
    schemaVersion: 1,
    project: 'demo',
    channel: 'production',
    channelRevision: 2,
    items: [{ kind: 'tokens', scope: 'shared', key: 'default', doc: { schemaVersion: 1 } }],
    release: {
      id: '01JENVELOPE',
      seq: 5,
      checksum: '0'.repeat(64),
      minPackage: '0.2.0',
      createdAt: '2026-12-09T00:00:00.000Z',
    },
    ...overrides,
  };
  base.release = {
    ...base.release,
    checksum: computeReleaseChecksum(base),
  };
  return base;
}

test('P1-N3 release entry stays React-free in the built bundle', () => {
  const bundle = readFileSync(new URL('../dist/release.js', import.meta.url), 'utf8');
  assert.doesNotMatch(bundle, /from\s*["']react(?:\/|["'])/);
});

test('P4-R3 TOKEN_SCHEMA matches theme.css builder variable names', () => {
  const fromCss = listBuilderTokenNamesFromThemeCss(themeSource);
  const fromSchema = Object.keys(TOKEN_SCHEMA).sort();
  assert.deepEqual(fromSchema, fromCss);
});

test('P4-R5 resolveTokens falls back missing dark to light layers', () => {
  const shared = {
    schemaVersion: 1,
    values: {
      'builder-accent': { light: '#112233' },
    },
  };
  const resolved = resolveTokens(shared);
  assert.equal(resolved['builder-accent']?.light, '#112233');
  assert.equal(resolved['builder-accent']?.dark, '#112233');
});

test('P4-T1 renderTokenCss rejects attack fragments in color values', () => {
  const defaults = readPackageTokenDefaults();
  const poisoned = {
    ...defaults,
    'builder-text': {
      light: '#ffffff;}body{background:red',
      dark: defaults['builder-text']?.dark ?? '#000000',
    },
  };
  assert.throws(() => renderTokenCss(poisoned), TokenCssSafetyError);
});

test('P4-T1 renderTokenCss keeps declarations closed for safe overrides', () => {
  const shared = {
    schemaVersion: 1,
    values: {
      'builder-text': { light: '#101010', dark: '#eeeeee' },
    },
  };
  const css = renderTokenCss(resolveTokens(shared));
  assert.ok(css.includes('--builder-text:#101010'));
  assert.ok(!css.includes('</style>'));
  assert.ok(!css.includes('url('));
});

const attackStrings = ['}', ';', '/*', '</style>', 'url(', '@import', '\n'];

for (const fragment of attackStrings) {
  test(`P4-T1 renderTokenCss rejects attack string ${JSON.stringify(fragment)} in value`, () => {
    const shared = {
      schemaVersion: 1,
      values: {
        'builder-muted': { light: `#aaaaaa${fragment}` },
      },
    };
    assert.throws(() => renderTokenCss(resolveTokens(shared)));
  });
}

test('P4-T3 and P4.4 contrastReport blocks body text under 4.5:1 and warns ui under 3:1', () => {
  const defaults = readPackageTokenDefaults();
  const ok = contrastReport(defaults, 'light');
  assert.equal(
    ok.filter((issue) => issue.severity === 'block').length,
    0,
    'package defaults should pass body text pairs',
  );
  const failingText = {
    ...defaults,
    'builder-text': { light: '#777777', dark: '#777777' },
    'builder-surface': { light: '#888888', dark: '#888888' },
  };
  const textIssues = contrastReport(failingText, 'light').filter((issue) => issue.pair.kind === 'text');
  assert.ok(textIssues.some((issue) => issue.severity === 'block'));

  const failingUi = {
    ...defaults,
    'builder-accent': { light: '#99aabb', dark: '#99aabb' },
    'builder-surface': { light: '#aabbcc', dark: '#aabbcc' },
  };
  const uiIssues = contrastReport(failingUi, 'light').filter((issue) => issue.pair.kind === 'ui');
  assert.ok(uiIssues.some((issue) => issue.severity === 'warn'));
  assert.ok(CONTRAST_PAIRS.length >= 3);
});

test('P8-E10 and P8-T2 readRelease rejects checksum mismatch', () => {
  const valid = envelope();
  assert.doesNotThrow(() => readRelease(valid));
  const bad = JSON.parse(JSON.stringify(valid));
  bad.release.checksum = createHash('sha256').update('tamper').digest('hex');
  assert.throws(() => readRelease(bad), (error) => {
    assert.ok(error instanceof ReleaseReadError);
    assert.equal(error.code, 'CHECKSUM');
    return true;
  });
});

test('readRelease rejects lower seq than last seen', () => {
  const valid = envelope();
  assert.throws(
    () => readRelease(valid, { lastSeenSeq: 6 }),
    (error) => error instanceof ReleaseReadError && error.code === 'STALE_SEQ',
  );
});

test('readRelease rejects lower channelRevision than last seen', () => {
  const valid = envelope();
  assert.throws(
    () => readRelease(valid, { lastSeenChannelRevision: 3 }),
    (error) => error instanceof ReleaseReadError && error.code === 'STALE_CHANNEL_REVISION',
  );
});

test('P1-R20 readRelease invalid envelope fails zod parse', () => {
  assert.throws(() => readRelease({}), (error) => {
    assert.ok(error instanceof ReleaseReadError);
    assert.equal(error.code, 'INVALID');
    return true;
  });
});