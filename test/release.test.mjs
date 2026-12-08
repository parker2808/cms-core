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
  UNSAFE_PATTERNS,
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

const defaultsForAttack = readPackageTokenDefaults();

for (const pattern of UNSAFE_PATTERNS) {
  test(`P4-T1 renderTokenCss rejects attack pattern ${JSON.stringify(pattern)} in value`, () => {
    const poisoned = {
      ...defaultsForAttack,
      'builder-muted': {
        light: `#aaaaaa${pattern}`,
        dark: defaultsForAttack['builder-muted']?.dark ?? '#000000',
      },
    };
    assert.throws(
      () => renderTokenCss(poisoned),
      (error) => error instanceof TokenCssSafetyError && error.code === 'UNSAFE_VALUE',
    );
  });
}

test('P4-T1 renderTokenCss rejects unsafe token names and case-variant injection', () => {
  const evilSchema = {
    'builder-evil;}': { type: 'color', group: 'color' },
  };
  const tokens = {
    'builder-evil;}': { light: '#101010', dark: '#202020' },
  };
  assert.throws(
    () => renderTokenCss(tokens, evilSchema),
    (error) => error instanceof TokenCssSafetyError && error.code === 'INVALID_NAME',
  );

  const casePoisoned = {
    ...defaultsForAttack,
    'builder-shadow': {
      light: {
        offsetX: { value: 0, unit: 'px' },
        offsetY: { value: 1, unit: 'px' },
        blur: { value: 2, unit: 'px' },
        spread: { value: 0, unit: 'px' },
        color: '</STYLE><script>',
      },
      dark: defaultsForAttack['builder-shadow']?.dark,
    },
  };
  assert.throws(
    () => renderTokenCss(casePoisoned),
    (error) => error instanceof TokenCssSafetyError && error.code === 'UNSAFE_VALUE',
  );

  const urlPoisoned = {
    ...defaultsForAttack,
    'builder-muted': {
      light: 'URL(https://evil.example)',
      dark: defaultsForAttack['builder-muted']?.dark ?? '#000000',
    },
  };
  assert.throws(
    () => renderTokenCss(urlPoisoned),
    (error) => error instanceof TokenCssSafetyError && error.code === 'UNSAFE_VALUE',
  );
});

test('P4-T3 contrastReport blocks low-contrast oklch body text pairs', () => {
  const oklchLow = {
    ...defaultsForAttack,
    'builder-surface': { light: 'oklch(20% 0.02 260)', dark: 'oklch(20% 0.02 260)' },
    'builder-text': { light: 'oklch(22% 0.02 260)', dark: 'oklch(22% 0.02 260)' },
  };
  const issues = contrastReport(oklchLow, 'dark').filter((issue) => issue.pair.kind === 'text');
  assert.ok(issues.some((issue) => issue.severity === 'block'));
});

test('P4-R4 every TOKEN_SCHEMA key has a package default and builder-shadow round-trips', () => {
  const defaults = readPackageTokenDefaults();
  for (const name of Object.keys(TOKEN_SCHEMA)) {
    assert.ok(defaults[name], `missing package default for ${name}`);
  }
  assert.ok(defaults['builder-shadow']?.light);
  const shared = {
    schemaVersion: 1,
    values: {
      'builder-shadow': {
        light: defaults['builder-shadow'].light,
        dark: defaults['builder-shadow'].dark,
      },
    },
  };
  const resolved = resolveTokens(shared);
  const css = renderTokenCss(resolved);
  assert.match(css, /--builder-shadow:/);
});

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

test('readRelease rejects tampered channelRevision with unchanged checksum', () => {
  const valid = envelope();
  const tampered = JSON.parse(JSON.stringify(valid));
  tampered.channelRevision = valid.channelRevision + 1;
  assert.throws(
    () => readRelease(tampered),
    (error) => error instanceof ReleaseReadError && error.code === 'CHECKSUM',
  );
});

test('readRelease rejects tampered items with unchanged checksum', () => {
  const valid = envelope();
  const tampered = JSON.parse(JSON.stringify(valid));
  tampered.items.push({
    kind: 'tokens',
    scope: 'shared',
    key: 'extra',
    doc: { schemaVersion: 1 },
  });
  assert.throws(
    () => readRelease(tampered),
    (error) => error instanceof ReleaseReadError && error.code === 'CHECKSUM',
  );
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