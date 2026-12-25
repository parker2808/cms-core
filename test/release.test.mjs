/* global AbortController, AbortSignal, setTimeout */
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';

import {
  colorValueSchema,
  ComponentConfigError,
  computeReleaseChecksum,
  CONTRAST_PAIRS,
  contrastReport,
  createDeliveryClient,
  listBuilderTokenNamesFromThemeCss,
  parseComponentConfigDoc,
  parseComponentOverrideDoc,
  readPackageTokenDefaults,
  readRelease,
  ReleaseReadError,
  renderTokenCss,
  resolveNodeProps,
  resolveTokens,
  shadowValueSchema,
  TOKEN_SCHEMA,
  TokenCssSafetyError,
  UNSAFE_PATTERNS,
  verifyWebhook,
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
  // S4 P1: a shadow equal to the package default emits nothing, so this round-trip uses a
  // changed light shadow (offsetY 30 px) and checks that it is emitted.
  const shared = {
    schemaVersion: 1,
    values: {
      'builder-shadow': {
        light: { ...defaults['builder-shadow'].light, offsetY: { value: 30, unit: 'px' } },
        dark: defaults['builder-shadow'].dark,
      },
    },
  };
  const resolved = resolveTokens(shared);
  const css = renderTokenCss(resolved);
  assert.match(css, /--builder-shadow:0px 30px 55px 0px #[0-9a-f]{6}/);
});

// S4 P2 (owner-approved D2): strict colour strings and shadow bounds.
const colorAccepted = (value) => colorValueSchema.safeParse(value).success;

test('S4 P2 V1 refuses oklch strings outside the strict grammar and colours over 64 characters', () => {
  const refused = [
    'oklch(. . .)',
    'oklch(0.5\n0.1 120)',
    'oklch(0.5 0.1 120deg)',
    'oklch(-0.1 0.1 120)',
    'oklch(1.5 0.1 120)',
    'oklch(100.1% 0.1 120)',
    'oklch(0.5 0.51 120)',
    'oklch(0.5 0.1 360.1)',
    `oklch(${' '.repeat(47)}0.5 0.1 120)`,
  ];
  for (const value of refused) {
    assert.equal(colorAccepted(value), false, JSON.stringify(value));
  }
});

test('S4 P2 V1 accepts oklch edges and a 64 character colour', () => {
  const accepted = [
    'oklch(0 0 0)',
    'oklch(1 0.5 360)',
    'oklch(100% 0.5 360)',
    'oklch(0.5% 0.1 120)',
    'oklch(.5 .1 120)',
    `oklch(${' '.repeat(46)}0.5 0.1 120)`,
    '#AABBCC',
  ];
  for (const value of accepted) {
    assert.equal(colorAccepted(value), true, JSON.stringify(value));
  }
});

test('S4 P2 V2 package defaults pass the strict values and emit no CSS', () => {
  const defaults = readPackageTokenDefaults();
  assert.deepEqual(defaults['builder-shadow'].light.blur, { value: 55, unit: 'px' });
  assert.deepEqual(defaults['builder-shadow'].dark.blur, { value: 65, unit: 'px' });
  assert.ok(shadowValueSchema.safeParse(defaults['builder-shadow'].light).success);
  assert.ok(shadowValueSchema.safeParse(defaults['builder-shadow'].dark).success);
  // S4 P1: values equal to the package defaults are not emitted.
  assert.equal(renderTokenCss(defaults), '');
});

const shadowBase = readPackageTokenDefaults()['builder-shadow'].light;
const shadowWith = (field, value) => ({ ...shadowBase, [field]: value });
const px = (value) => ({ value, unit: 'px' });
const rem = (value) => ({ value, unit: 'rem' });

test('S4 P2 V3 shadow offsets and spread accept -100..100 px and -6.25..6.25 rem, edges included', () => {
  for (const field of ['offsetX', 'offsetY', 'spread']) {
    for (const length of [px(-100), px(100), px(0), rem(-6.25), rem(6.25)]) {
      assert.equal(shadowValueSchema.safeParse(shadowWith(field, length)).success, true, `${field} ${JSON.stringify(length)}`);
    }
    for (const length of [px(-100.01), px(100.01), rem(-6.26), rem(6.26)]) {
      assert.equal(shadowValueSchema.safeParse(shadowWith(field, length)).success, false, `${field} ${JSON.stringify(length)}`);
    }
  }
});

test('S4 P2 V3 shadow blur accepts 0..200 px and 0..12.5 rem, edges included', () => {
  for (const length of [px(0), px(200), rem(0), rem(12.5)]) {
    assert.equal(shadowValueSchema.safeParse(shadowWith('blur', length)).success, true, JSON.stringify(length));
  }
  for (const length of [px(-0.01), px(200.01), rem(-0.01), rem(12.51)]) {
    assert.equal(shadowValueSchema.safeParse(shadowWith('blur', length)).success, false, JSON.stringify(length));
  }
});

test('S4 P2 V3 shadow colour follows the strict colour rules', () => {
  assert.equal(shadowValueSchema.safeParse(shadowWith('color', 'rgba(0,0,0,0.2)')).success, false);
  assert.equal(shadowValueSchema.safeParse(shadowWith('color', 'oklch(. . .)')).success, false);
});

// S4 P1 (owner-approved D2): output targets .cms-core, emits only values that differ from the
// package, and re-zeroes motion under reduced motion. Exact strings, so each mutant changes one.
const P1_LIGHT = '.cms-core.cms-core';
const P1_DARK =
  ':where([data-theme=dark]) .cms-core.cms-core,.dark .cms-core.cms-core:not([data-theme]),.cms-core.cms-core[data-theme=dark]';
const p1Defaults = readPackageTokenDefaults();
const p1Doc = (name, modes) => ({ schemaVersion: 1, values: { [name]: modes } });

test('S4 P1 K1 package defaults and an empty doc render no CSS', () => {
  assert.equal(renderTokenCss(p1Defaults), '');
  assert.equal(renderTokenCss(resolveTokens()), '');
});

test('S4 P1 K2 a light change emits both blocks, dark falling back to light', () => {
  const css = renderTokenCss(resolveTokens(p1Doc('builder-text', { light: '#101010' })));
  assert.equal(css, `${P1_LIGHT}{--builder-text:#101010}${P1_DARK}{--builder-text:#101010}`);
});

test('S4 P1 K3 a dark-only change emits the dark block only', () => {
  const css = renderTokenCss(
    resolveTokens(p1Doc('builder-text', { light: p1Defaults['builder-text'].light, dark: '#eeeeee' })),
  );
  assert.equal(css, `${P1_DARK}{--builder-text:#eeeeee}`);
});

test('S4 P1 dark equal to the package dark with light unchanged emits nothing', () => {
  const css = renderTokenCss(
    resolveTokens(
      p1Doc('builder-text', {
        light: p1Defaults['builder-text'].light,
        dark: p1Defaults['builder-text'].dark,
      }),
    ),
  );
  assert.equal(css, '');
});

test('S4 P1 dark equal to the package dark with light changed emits both blocks', () => {
  const css = renderTokenCss(
    resolveTokens(
      p1Doc('builder-text', { light: '#101010', dark: p1Defaults['builder-text'].dark }),
    ),
  );
  assert.equal(
    css,
    `${P1_LIGHT}{--builder-text:#101010}${P1_DARK}{--builder-text:${p1Defaults['builder-text'].dark}}`,
  );
});

test('S4 P1 K4 dark selectors are theme.css dark forms with the class doubled', () => {
  // theme.css writes the attribute quoted; the output may write it bare (same selector).
  for (const form of [
    ":where([data-theme='dark']) .cms-core",
    ".dark .cms-core:not([data-theme])",
    ".cms-core[data-theme='dark']",
  ]) {
    assert.ok(themeSource.includes(form), form);
  }
  const css = renderTokenCss(resolveTokens(p1Doc('builder-text', { light: '#101010' })));
  assert.ok(css.startsWith(`${P1_LIGHT}{`));
  assert.ok(css.includes(`${P1_DARK}{`));
  assert.doesNotMatch(css, /:root/);
});

test('S4 P1 K5 motion in either mode is zeroed again under reduced motion, last', () => {
  const dark = renderTokenCss(
    resolveTokens(p1Doc('builder-motion-fast', { light: p1Defaults['builder-motion-fast'].light, dark: 300 })),
  );
  assert.equal(
    dark,
    `${P1_DARK}{--builder-motion-fast:300ms}@media (prefers-reduced-motion: reduce){${P1_LIGHT},${P1_DARK}{--builder-motion-fast:0ms}}`,
  );
  const light = renderTokenCss(resolveTokens(p1Doc('builder-motion-fast', { light: 300 })));
  assert.equal(
    light,
    `${P1_LIGHT}{--builder-motion-fast:300ms}${P1_DARK}{--builder-motion-fast:300ms}@media (prefers-reduced-motion: reduce){${P1_LIGHT},${P1_DARK}{--builder-motion-fast:0ms}}`,
  );
});

test('S4 P1 K6 shadow lengths keep their rem unit', () => {
  const base = p1Defaults['builder-shadow'].light;
  const css = renderTokenCss(
    resolveTokens(
      p1Doc('builder-shadow', { light: { ...base, offsetY: { value: 1.25, unit: 'rem' } } }),
    ),
  );
  assert.ok(css.includes(`--builder-shadow:0px 1.25rem 55px 0px ${base.color}`));
  assert.ok(css.startsWith(`${P1_LIGHT}{`));
});

test('S4 P1 dark values of any type are emitted in dark only', () => {
  const css = renderTokenCss(
    resolveTokens(
      p1Doc('builder-font-body', {
        light: p1Defaults['builder-font-body'].light,
        dark: 'system-serif',
      }),
    ),
  );
  assert.equal(
    css,
    `${P1_DARK}{--builder-font-body:ui-serif,Georgia,Cambria,'Times New Roman',serif}`,
  );
});

test('S4 P1 a name with no package default counts as changed in both modes', () => {
  const schema = { 'builder-custom': { type: 'color', group: 'color' } };
  const css = renderTokenCss(
    { 'builder-custom': { light: '#101010', dark: '#202020' } },
    schema,
  );
  assert.equal(css, `${P1_LIGHT}{--builder-custom:#101010}${P1_DARK}{--builder-custom:#202020}`);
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

// Rollback: the channel moves back to an older release, so seq drops and channelRevision rises.
function rolledBackEnvelope(overrides = {}) {
  return envelope({
    channelRevision: 3,
    release: { id: '01JROLLBACK', seq: 2, minPackage: '0.2.0', createdAt: validCreatedAt() },
    ...overrides,
  });
}

test('S6 P1 readRelease accepts a rollback: lower seq with higher channelRevision (P9-R6)', () => {
  const rollback = rolledBackEnvelope();
  const accepted = readRelease(rollback, { lastSeenSeq: 5, lastSeenChannelRevision: 2 });
  assert.equal(accepted.release.seq, 2);
  assert.equal(accepted.channelRevision, 3);
});

test('S6 P1 readRelease refuses an older channelRevision even with a higher seq', () => {
  const older = envelope({
    channelRevision: 1,
    release: { id: '01JOLDREV', seq: 9, minPackage: '0.2.0', createdAt: validCreatedAt() },
  });
  assert.throws(
    () => readRelease(older, { lastSeenSeq: 5, lastSeenChannelRevision: 2 }),
    (error) => error instanceof ReleaseReadError && error.code === 'STALE_CHANNEL_REVISION',
  );
});

test('S6 P1 readRelease refuses a lower seq at the same channelRevision', () => {
  const sameRevision = envelope({
    release: { id: '01JSAMEREV', seq: 4, minPackage: '0.2.0', createdAt: validCreatedAt() },
  });
  assert.throws(
    () => readRelease(sameRevision, { lastSeenSeq: 5, lastSeenChannelRevision: 2 }),
    (error) => error instanceof ReleaseReadError && error.code === 'STALE_SEQ',
  );
});

test('S6 P1 readRelease with only lastSeenSeq still refuses a lower seq', () => {
  assert.throws(
    () => readRelease(rolledBackEnvelope(), { lastSeenSeq: 5 }),
    (error) => error instanceof ReleaseReadError && error.code === 'STALE_SEQ',
  );
});

test('S6 P1 checksum vector for today\'s fields is unchanged', () => {
  const vector = {
    schemaVersion: 1,
    project: 'demo',
    channel: 'production',
    channelRevision: 2,
    items: [
      { kind: 'tokens', scope: 'shared', key: 'default', doc: { schemaVersion: 1 } },
      { kind: 'page', scope: 'demo', key: 'home', doc: { b: [1, 'x'], a: null } },
    ],
    release: {
      id: '01JVECTOR',
      seq: 5,
      checksum: '0'.repeat(64),
      minPackage: '0.2.0',
      createdAt: '2026-12-09T00:00:00.000Z',
    },
  };
  assert.equal(
    computeReleaseChecksum(vector),
    'cd6372bffaa43f4c7fb2527eda8b2c7e306e20d66813ef8bd780ce0f777cd7fe',
  );
});

test('S6 P1 readRelease keeps unknown fields and includes them in the checksum (P9-R7)', () => {
  const future = envelope({
    futureField: { mode: 'x' },
    release: {
      id: '01JFUTURE',
      seq: 5,
      minPackage: '0.2.0',
      createdAt: validCreatedAt(),
      releaseNote: 'n',
    },
    items: [
      {
        kind: 'tokens',
        scope: 'shared',
        key: 'default',
        doc: { schemaVersion: 1 },
        label: 'L',
      },
    ],
  });
  const accepted = readRelease(future);
  assert.deepEqual(accepted.futureField, { mode: 'x' });
  assert.equal(accepted.release.releaseNote, 'n');
  assert.equal(accepted.items[0].label, 'L');
});

test('S6 P1 tampered unknown fields fail the checksum', () => {
  const tamperers = [
    (copy) => {
      copy.futureField.mode = 'y';
    },
    (copy) => {
      copy.release.releaseNote = 'changed';
    },
    (copy) => {
      copy.items[0].label = 'changed';
    },
  ];
  for (const tamper of tamperers) {
    const copy = JSON.parse(
      JSON.stringify(
        envelope({
          futureField: { mode: 'x' },
          release: { id: '01JTAMPER', seq: 5, minPackage: '0.2.0', createdAt: validCreatedAt(), releaseNote: 'n' },
          items: [{ kind: 'tokens', scope: 'shared', key: 'default', doc: { schemaVersion: 1 }, label: 'L' }],
        }),
      ),
    );
    tamper(copy);
    assert.throws(
      () => readRelease(copy),
      (error) => error instanceof ReleaseReadError && error.code === 'CHECKSUM',
    );
  }
});

test('S6 P1 readRelease covers optional imageHosts with the checksum', () => {
  const hosted = envelope({ imageHosts: ['cdn.example.com'] });
  assert.deepEqual(readRelease(hosted).imageHosts, ['cdn.example.com']);
  const tampered = JSON.parse(JSON.stringify(hosted));
  tampered.imageHosts = ['evil.example.com'];
  assert.throws(
    () => readRelease(tampered),
    (error) => error instanceof ReleaseReadError && error.code === 'CHECKSUM',
  );
});

test('S6 P1 readRelease refuses imageHosts that is not an array of strings', () => {
  assert.throws(
    () => readRelease(envelope({ imageHosts: 'cdn.example.com' })),
    (error) => error instanceof ReleaseReadError && error.code === 'INVALID',
  );
});

test('P1-R20 readRelease invalid envelope fails zod parse', () => {
  assert.throws(() => readRelease({}), (error) => {
    assert.ok(error instanceof ReleaseReadError);
    assert.equal(error.code, 'INVALID');
    return true;
  });
});

function validCreatedAt() {
  return '2026-12-09T00:00:00.000Z';
}

function sharedButtonConfig(overrides = {}) {
  return {
    schemaVersion: 1,
    componentType: 'button',
    componentVersion: 1,
    defaults: { label: 'Default', tone: 'neutral' },
    variants: [
      {
        key: 'primary',
        label: { en: 'Primary', vi: 'Chinh' },
        props: { tone: 'accent' },
      },
    ],
    sizes: { sm: true, md: true, lg: true },
    sizeProps: { md: { padding: 'md' } },
    tokenBindings: {},
    enabled: true,
    ...overrides,
  };
}

test('P5.2 ComponentConfigDoc rejects more than 12 variants', () => {
  const variants = Array.from({ length: 13 }, (_, index) => ({
    key: `v${index}`,
    label: { en: `V${index}`, vi: `V${index}` },
    props: {},
  }));
  assert.throws(
    () => parseComponentConfigDoc(sharedButtonConfig({ variants })),
    (error) => error instanceof ComponentConfigError && error.code === 'INVALID',
  );
});

test('P5.2 ComponentConfigDoc rejects unknown top-level keys', () => {
  assert.throws(
    () => parseComponentConfigDoc({ ...sharedButtonConfig(), extra: true }),
    (error) => error instanceof ComponentConfigError,
  );
});

test('P5.3 override cannot add a variant key', () => {
  const shared = parseComponentConfigDoc(sharedButtonConfig());
  assert.throws(
    () =>
      parseComponentOverrideDoc(shared, {
        schemaVersion: 1,
        variants: { ghost: { tone: 'ghost' } },
      }),
    (error) => error instanceof ComponentConfigError && error.code === 'UNKNOWN_VARIANT',
  );
});

test('P5.3 override cannot toggle components via enabled field', () => {
  const shared = parseComponentConfigDoc(sharedButtonConfig());
  assert.throws(
    () =>
      parseComponentOverrideDoc(shared, {
        schemaVersion: 1,
        enabled: false,
      }),
    (error) => error instanceof ComponentConfigError && error.code === 'INVALID',
  );
});

test('P5-E3 resolveNodeProps uses defaults when variant is missing', () => {
  const shared = parseComponentConfigDoc(sharedButtonConfig());
  const resolved = resolveNodeProps(
    { label: 'Package' },
    shared,
    undefined,
    { variant: 'removed', props: { base: { label: 'Node' } } },
    'mobile',
  );
  assert.equal(resolved.label, 'Node');
  assert.equal(resolved.tone, 'neutral');
});

test('P5-R4 resolveNodeProps merges package, shared, override, variant, size, and node layers', () => {
  const shared = parseComponentConfigDoc(sharedButtonConfig());
  const override = parseComponentOverrideDoc(shared, {
    schemaVersion: 1,
    defaults: { tone: 'override-default' },
    variants: { primary: { tone: 'override-variant' } },
  });
  const resolved = resolveNodeProps(
    { label: 'Package', tone: 'package' },
    shared,
    override,
    {
      variant: 'primary',
      size: 'md',
      props: { base: { label: 'Node' }, mobile: { tone: 'mobile' } },
    },
    'mobile',
  );
  assert.deepEqual({ ...resolved }, {
    label: 'Node',
    tone: 'mobile',
    padding: 'md',
  });
});

test('P5-T3 resolveNodeProps blocks prototype pollution keys', () => {
  const shared = parseComponentConfigDoc(sharedButtonConfig());
  const pollutedBase = JSON.parse('{"__proto__":{"polluted":true},"label":"x"}');
  assert.throws(
    () =>
      resolveNodeProps(
        {},
        shared,
        undefined,
        { props: { base: pollutedBase } },
        'mobile',
      ),
    /forbidden prop key/,
  );
});

function mockDeliveryResponse(status, body, headers = {}) {
  const normalized = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return normalized[name.toLowerCase()] ?? null;
      },
    },
    async json() {
      return body;
    },
  };
}

function signedWebhook(secret, timestamp, body) {
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

function signedWebhookKey(key, timestamp, body) {
  const signature = createHmac('sha256', key).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

test('P9-R23 verifyWebhook accepts a valid signature', () => {
  const secret = 'whsec_test';
  const body = '{"event":"release.published"}';
  const now = 1_700_000_000;
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': signedWebhook(secret, now, body) }, rawBody: body },
      secret,
      now,
    ),
    true,
  );
});

test('P9-R23 verifyWebhook accepts drift exactly 300 s in the past', () => {
  const secret = 'whsec_test';
  const body = '{}';
  const timestamp = 1_700_000_000;
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': signedWebhook(secret, timestamp, body) }, rawBody: body },
      secret,
      timestamp + 300,
    ),
    true,
  );
});

test('P9-E10 verifyWebhook rejects drift over 300 s in the past', () => {
  const secret = 'whsec_test';
  const body = '{}';
  const timestamp = 1_700_000_000;
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': signedWebhook(secret, timestamp, body) }, rawBody: body },
      secret,
      timestamp + 301,
    ),
    false,
  );
});

test('P9-R23 verifyWebhook accepts drift exactly 300 s in the future', () => {
  const secret = 'whsec_test';
  const body = '{}';
  const timestamp = 1_700_000_000;
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': signedWebhook(secret, timestamp, body) }, rawBody: body },
      secret,
      timestamp - 300,
    ),
    true,
  );
});

test('P9-E10 verifyWebhook rejects drift over 300 s in the future', () => {
  const secret = 'whsec_test';
  const body = '{}';
  const timestamp = 1_700_000_000;
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': signedWebhook(secret, timestamp, body) }, rawBody: body },
      secret,
      timestamp - 301,
    ),
    false,
  );
});

test('P9-T4 verifyWebhook rejects wrong signature', () => {
  const secret = 'whsec_test';
  const body = '{}';
  const timestamp = 1_700_000_000;
  assert.equal(
    verifyWebhook(
      {
        headers: { 'x-cms-signature': `t=${timestamp},v1=${'ab'.repeat(32)}` },
        rawBody: body,
      },
      secret,
      timestamp,
    ),
    false,
  );
});

test('P9-T4 verifyWebhook rejects wrong signature length', () => {
  const secret = 'whsec_test';
  const body = '{}';
  const timestamp = 1_700_000_000;
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': `t=${timestamp},v1=abc` }, rawBody: body },
      secret,
      timestamp,
    ),
    false,
  );
});

test('P9-T4 verifyWebhook rejects missing signature header', () => {
  assert.equal(verifyWebhook({ headers: {}, rawBody: '{}' }, 'secret', 1), false);
});

test('P9-E9 verifyWebhook accepts previous secret during overlap', () => {
  const body = '{"event":"channel.moved"}';
  const timestamp = 1_700_000_100;
  const previous = 'old-secret';
  assert.equal(
    verifyWebhook(
      {
        headers: { 'x-cms-signature': signedWebhook(previous, timestamp, body) },
        rawBody: body,
      },
      'new-secret',
      timestamp,
      { previousSecret: previous },
    ),
    true,
  );
});

test('P9-R9 createDeliveryClient sends X-CMS-Package and Bearer auth', async () => {
  const valid = envelope();
  const token = 'cmsd_test_token_never_leak';
  let seenAuth;
  let seenPackage;
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token,
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: valid,
    fetch: async (_url, init) => {
      seenAuth = init?.headers?.Authorization;
      seenPackage = init?.headers?.['X-CMS-Package'];
      return mockDeliveryResponse(200, valid, { etag: '"demo.production.etag"' });
    },
  });
  const result = await client.get();
  assert.equal(result.source, 'network');
  assert.equal(seenAuth, `Bearer ${token}`);
  assert.equal(seenPackage, '0.2.0');
});

test('P9-T7 createDeliveryClient rejects lower seq via readRelease and falls back', async () => {
  const bundled = envelope({ release: { id: 'bundled', seq: 1, minPackage: '0.1.0', createdAt: validCreatedAt() } });
  const stale = envelope({ release: { id: 'stale', seq: 4, minPackage: '0.1.0', createdAt: validCreatedAt() } });
  const fresh = envelope();
  const token = 'cmsd_seq_test_token';
  let call = 0;
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token,
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch: async () => {
      call += 1;
      if (call === 1) {
        return mockDeliveryResponse(200, fresh);
      }
      return mockDeliveryResponse(200, stale);
    },
  });
  await client.get();
  const second = await client.get();
  assert.equal(second.source, 'cache');
  assert.equal(second.envelope.release.seq, 5);
});

test('P8-E10 createDeliveryClient rejects bad checksum and uses bundled fallback', async () => {
  const bundled = envelope({ project: 'demo', channel: 'production', release: { id: 'bundle', seq: 1, minPackage: '0.1.0', createdAt: validCreatedAt() } });
  const bad = envelope();
  bad.release.checksum = createHash('sha256').update('bad').digest('hex');
  const token = 'cmsd_checksum_token';
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token,
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch: async () => mockDeliveryResponse(200, bad),
  });
  const result = await client.get();
  assert.equal(result.source, 'bundled');
  assert.equal(result.envelope.release.id, 'bundle');
});

test('P9-T1 createDeliveryClient never leaks token in fallback warnings', async () => {
  const bundled = envelope();
  const token = 'cmsd_super_secret_value_xyz';
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token,
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch: async () => {
      throw new Error(`upstream failed with ${token}`);
    },
  });
  const result = await client.get();
  assert.equal(result.source, 'bundled');
  for (const warning of result.warnings ?? []) {
    assert.doesNotMatch(warning, /cmsd_super_secret_value_xyz/);
  }
});

test('createDeliveryClient handles 304 with cache and 401 with fallback', async () => {
  const bundled = envelope();
  const token = 'cmsd_cache_token';
  let call = 0;
  let secondIfNoneMatch;
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token,
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch: async (_url, init) => {
      call += 1;
      if (call === 1) {
        return mockDeliveryResponse(200, bundled, { etag: '"etag-1"' });
      }
      if (call === 2) {
        secondIfNoneMatch = init?.headers?.['If-None-Match'];
        return mockDeliveryResponse(304, null);
      }
      return mockDeliveryResponse(401, { error: { code: 'UNAUTHORIZED' } });
    },
  });
  const first = await client.get();
  assert.equal(first.source, 'network');
  const cached = await client.get();
  assert.equal(cached.source, 'cache');
  assert.equal(secondIfNoneMatch, '"etag-1"');
  const unauthorized = await client.get();
  assert.equal(unauthorized.source, 'cache');
  assert.ok(
    (unauthorized.warnings ?? []).some((line) => line.includes('401')),
    'expected 401 fallback warning',
  );
});

test('P9-R2 createDeliveryClient aborts hung fetch via timeoutMs and later get succeeds', async () => {
  const bundled = envelope();
  const token = 'cmsd_timeout_token';
  let calls = 0;
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token,
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    timeoutMs: 25,
    fetch: async (_url, init) => {
      calls += 1;
      if (calls === 1) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        if (init?.signal?.aborted) {
          throw new Error('delivery request aborted');
        }
        return mockDeliveryResponse(200, bundled);
      }
      return mockDeliveryResponse(200, bundled);
    },
  });
  const first = await client.get();
  assert.equal(first.source, 'bundled');
  const second = await client.get();
  assert.equal(second.source, 'network');
});

test('P9-R2 createDeliveryClient honours caller abort signal', async () => {
  const bundled = envelope();
  const controller = new AbortController();
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token: 'cmsd_abort_token',
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    timeoutMs: 5000,
    signal: controller.signal,
    fetch: async (_url, init) => {
      controller.abort();
      await Promise.resolve();
      if (init?.signal?.aborted) {
        throw new Error('caller aborted');
      }
      return mockDeliveryResponse(200, bundled);
    },
  });
  const result = await client.get();
  assert.equal(result.source, 'bundled');
});

test('P9-R2 createDeliveryClient ignores aborted one-shot construction signal on later get', async () => {
  const bundled = envelope();
  const oneShot = AbortSignal.timeout(5);
  await new Promise((resolve) => setTimeout(resolve, 25));
  let calls = 0;
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token: 'cmsd_oneshot_token',
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    signal: oneShot,
    fetch: async (_url, init) => {
      assert.equal(init?.signal?.aborted, false);
      calls += 1;
      return mockDeliveryResponse(200, bundled);
    },
  });
  const result = await client.get();
  assert.equal(result.source, 'network');
  assert.equal(calls, 1);
});

test('P9-R6 createDeliveryClient seeds lastSeenSeq from bundled on cold start', async () => {
  const bundled = envelope({
    release: { id: 'bundled-high', seq: 8, minPackage: '0.1.0', createdAt: validCreatedAt() },
  });
  const stale = envelope({
    release: { id: 'stale-low', seq: 3, minPackage: '0.1.0', createdAt: validCreatedAt() },
  });
  const token = 'cmsd_cold_seq_token';
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token,
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch: async () => mockDeliveryResponse(200, stale),
  });
  const result = await client.get();
  assert.equal(result.source, 'bundled');
  assert.equal(result.envelope.release.seq, 8);
});

test('P9-R6 createDeliveryClient seeds lastSeenChannelRevision from bundled on cold start', async () => {
  const bundled = envelope({ channelRevision: 9 });
  const stale = envelope({ channelRevision: 2 });
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token: 'cmsd_cold_rev_token',
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch: async () => mockDeliveryResponse(200, stale),
  });
  const result = await client.get();
  assert.equal(result.source, 'bundled');
  assert.equal(result.envelope.channelRevision, 9);
});

function clientFor(bundled, fetch, overrides = {}) {
  return createDeliveryClient({
    baseUrl: 'https://studio.example',
    token: 'cmsd_rollback_token',
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch,
    ...overrides,
  });
}

test('S6 P1 createDeliveryClient accepts a rollback to a lower seq with a higher channelRevision', async () => {
  const bundled = envelope();
  const rollback = rolledBackEnvelope();
  let call = 0;
  const client = clientFor(bundled, async () => {
    call += 1;
    return mockDeliveryResponse(200, call === 1 ? envelope() : rollback);
  });
  await client.get();
  const after = await client.get();
  assert.equal(after.source, 'network');
  assert.equal(after.envelope.release.seq, 2);
  assert.equal(after.envelope.channelRevision, 3);
});

test('S6 P1 createDeliveryClient refuses a lower seq at the same channelRevision', async () => {
  const bundled = envelope();
  const held = envelope();
  const sameRevisionLower = envelope({
    release: { id: '01JSAME', seq: 4, minPackage: '0.2.0', createdAt: validCreatedAt() },
  });
  let call = 0;
  const client = clientFor(bundled, async () => {
    call += 1;
    return mockDeliveryResponse(200, call === 1 ? held : sameRevisionLower);
  });
  await client.get();
  const after = await client.get();
  assert.equal(after.source, 'cache');
  assert.equal(after.envelope.release.seq, 5);
});

test('S6 P1 createDeliveryClient refuses a response for another project', async () => {
  const bundled = envelope();
  const client = clientFor(bundled, async () =>
    mockDeliveryResponse(200, envelope({ project: 'other' })),
  );
  const result = await client.get();
  assert.equal(result.source, 'bundled');
  assert.ok((result.warnings ?? []).some((line) => line.includes('project or channel')));
});

test('S6 P1 createDeliveryClient refuses a response for another channel', async () => {
  const bundled = envelope();
  const client = clientFor(bundled, async () =>
    mockDeliveryResponse(200, envelope({ channel: 'staging' })),
  );
  const result = await client.get();
  assert.equal(result.source, 'bundled');
  assert.ok((result.warnings ?? []).some((line) => line.includes('project or channel')));
});

test('S6 P1 createDeliveryClient accepts a response with unknown fields (P9-R7)', async () => {
  const bundled = envelope();
  const future = envelope({ futureField: { mode: 'x' }, imageHosts: ['cdn.example.com'] });
  const client = clientFor(bundled, async () => mockDeliveryResponse(200, future));
  const result = await client.get();
  assert.equal(result.source, 'network');
  assert.deepEqual(result.envelope.imageHosts, ['cdn.example.com']);
  assert.deepEqual(result.envelope.futureField, { mode: 'x' });
});

test('P9-T1 createDeliveryClient never leaks token when json() fails', async () => {
  const bundled = envelope();
  const token = 'cmsd_json_leak_token_secret';
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token,
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      async json() {
        throw new Error(`parse failed ${token}`);
      },
    }),
  });
  const result = await client.get();
  for (const warning of result.warnings ?? []) {
    assert.doesNotMatch(warning, /cmsd_json_leak_token_secret/);
  }
});


test('P9-E7 createDeliveryClient warns on 404 fallback', async () => {
  const bundled = envelope();
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token: 'cmsd_404_token',
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch: async () => mockDeliveryResponse(404, { error: { code: 'NOT_FOUND' } }),
  });
  const result = await client.get();
  assert.equal(result.source, 'bundled');
  assert.ok((result.warnings ?? []).some((line) => line.includes('404')));
});

test('P9-E7 createDeliveryClient minPackage greater than client warns and falls back', async () => {
  const bundled = envelope({
    release: { id: 'bundle', seq: 1, minPackage: '0.1.0', createdAt: validCreatedAt() },
  });
  const tooNew = envelope({
    release: { id: 'too-new', seq: 6, minPackage: '9.9.9', createdAt: validCreatedAt() },
  });
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token: 'cmsd_minpkg_token',
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch: async () => mockDeliveryResponse(200, tooNew),
  });
  const result = await client.get();
  assert.equal(result.source, 'bundled');
  assert.ok(
    (result.warnings ?? []).some((line) => line.includes('minPackage') && line.includes('9.9.9')),
  );
});

test('P5-R4 resolveNodeProps applies shared defaults and variant props', () => {
  const shared = parseComponentConfigDoc(sharedButtonConfig());
  const resolved = resolveNodeProps(
    {},
    shared,
    undefined,
    { variant: 'primary', props: {} },
    'desktop',
  );
  assert.equal(resolved.label, 'Default');
  assert.equal(resolved.tone, 'accent');
});

test('P5-T3 resolveNodeProps returns a plain object prototype', () => {
  const shared = parseComponentConfigDoc(sharedButtonConfig());
  const resolved = resolveNodeProps({ label: 'Package' }, shared, undefined, { props: {} }, 'mobile');
  assert.equal(Object.getPrototypeOf(resolved), Object.prototype);
});

test('P5-T3 resolveNodeProps blocks prototype pollution in package defaults', () => {
  const shared = parseComponentConfigDoc(sharedButtonConfig());
  const packageDefaults = JSON.parse('{"__proto__":{"polluted":true},"label":"x"}');
  assert.throws(
    () => resolveNodeProps(packageDefaults, shared, undefined, { props: {} }, 'mobile'),
    /forbidden prop key/,
  );
});

test('P5-T3 resolveNodeProps blocks prototype pollution in shared defaults', () => {
  assert.throws(
    () =>
      parseComponentConfigDoc(
        sharedButtonConfig({
          defaults: JSON.parse('{"__proto__":{"polluted":true},"label":"bad"}'),
        }),
      ),
    /forbidden prop key/,
  );
});

test('P5-T3 resolveNodeProps blocks prototype pollution in override defaults', () => {
  const shared = parseComponentConfigDoc(sharedButtonConfig());
  assert.throws(
    () =>
      parseComponentOverrideDoc(shared, {
        schemaVersion: 1,
        defaults: { constructor: 1 },
      }),
    /forbidden prop key/,
  );
});

test('P5-T3 resolveNodeProps blocks prototype pollution in variant props', () => {
  assert.throws(
    () =>
      parseComponentConfigDoc(
        sharedButtonConfig({
          variants: [
            {
              key: 'primary',
              label: { en: 'Primary', vi: 'Chinh' },
              props: JSON.parse('{"__proto__":{"polluted":true},"tone":"accent"}'),
            },
          ],
        }),
      ),
    /forbidden prop key/,
  );
});

test('P5-T3 resolveNodeProps blocks prototype pollution in node mobile props', () => {
  const shared = parseComponentConfigDoc(sharedButtonConfig());
  assert.throws(
    () =>
      resolveNodeProps(
        {},
        shared,
        undefined,
        { props: { mobile: JSON.parse('{"__proto__":{"polluted":true},"tone":"mobile"}') } },
        'mobile',
      ),
    /forbidden prop key/,
  );
});

test('P9-T4 verifyWebhook rejects missing t in signature header', () => {
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': 'v1=ab'.repeat(16) }, rawBody: '{}' },
      'secret',
      100,
    ),
    false,
  );
});

test('P9-T4 verifyWebhook rejects NaN t in signature header', () => {
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': 't=not-a-number,v1=' + 'ab'.repeat(32) }, rawBody: '{}' },
      'secret',
      100,
    ),
    false,
  );
});

test('P9-T4 verifyWebhook rejects non-hex v1', () => {
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': 't=100,v1=ghij' }, rawBody: '{}' },
      'secret',
      100,
    ),
    false,
  );
});

test('P9-T4 verifyWebhook reads Headers-like get() source', () => {
  const secret = 'whsec_headers_like';
  const body = '{"ok":true}';
  const timestamp = 1_700_000_200;
  const headers = {
    get(name) {
      if (name.toLowerCase() === 'x-cms-signature') {
        return signedWebhook(secret, timestamp, body);
      }
      return null;
    },
  };
  assert.equal(verifyWebhook({ headers, rawBody: body }, secret, timestamp), true);
});

test('P9-T4 verifyWebhook uses first array header value', () => {
  const secret = 'whsec_array_hdr';
  const body = '{}';
  const timestamp = 1_700_000_300;
  assert.equal(
    verifyWebhook(
      {
        headers: { 'x-cms-signature': [signedWebhook(secret, timestamp, body), 't=0,v1=00'] },
        rawBody: body,
      },
      secret,
      timestamp,
    ),
    true,
  );
});

test('P9-T4 verifyWebhook rejects empty secret even when signature uses empty HMAC key', () => {
  const body = '{}';
  const timestamp = 1_700_000_410;
  const header = signedWebhookKey('', timestamp, body);
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': header }, rawBody: body },
      '',
      timestamp,
    ),
    false,
  );
});

test('P9-T4 verifyWebhook rejects non-string secret with valid signature', () => {
  const secret = 'whsec_non_string';
  const body = '{}';
  const timestamp = 1_700_000_420;
  const req = {
    headers: { 'x-cms-signature': signedWebhook(secret, timestamp, body) },
    rawBody: body,
  };
  assert.equal(verifyWebhook(req, /** @type {any} */ (null), timestamp), false);
  assert.equal(verifyWebhook(req, /** @type {any} */ (undefined), timestamp), false);
  assert.equal(verifyWebhook(req, /** @type {any} */ (0), timestamp), false);
});

test('P9-T4 verifyWebhook rejects non-finite nowSec and maxDriftSec with valid signature', () => {
  const secret = 'whsec_nan';
  const body = '{}';
  const timestamp = 1_700_000_400;
  const header = signedWebhook(secret, timestamp, body);
  const req = { headers: { 'x-cms-signature': header }, rawBody: body };
  assert.equal(verifyWebhook(req, secret, Number.NaN), false);
  assert.equal(verifyWebhook(req, secret, timestamp, { maxDriftSec: Number.NaN }), false);
  assert.equal(verifyWebhook(req, secret, timestamp, { maxDriftSec: Infinity }), false);
});

test('P9-T4 verifyWebhook rejects negative maxDriftSec with matching timestamp', () => {
  const secret = 'whsec_neg';
  const body = '{}';
  const timestamp = 1_700_000_500;
  const header = signedWebhook(secret, timestamp, body);
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': header }, rawBody: body },
      secret,
      timestamp,
      { maxDriftSec: -1 },
    ),
    false,
  );
});

test('P9-E9 verifyWebhook rejects wrong previousSecret when primary fails', () => {
  const body = '{}';
  const timestamp = 1_700_000_600;
  const good = 'overlap-good';
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': signedWebhook(good, timestamp, body) }, rawBody: body },
      'primary-secret',
      timestamp,
      { previousSecret: 'wrong-prev' },
    ),
    false,
  );
});

test('P9-E9 verifyWebhook rejects empty previousSecret when forgery uses empty HMAC key', () => {
  const body = '{}';
  const timestamp = 1_700_000_700;
  const header = signedWebhookKey('', timestamp, body);
  assert.equal(
    verifyWebhook(
      { headers: { 'x-cms-signature': header }, rawBody: body },
      'real',
      timestamp,
      { previousSecret: '' },
    ),
    false,
  );
});

test('P9-E7 createDeliveryClient treats 5xx as fallback to cache', async () => {
  const bundled = envelope();
  const token = 'cmsd_5xx_token';
  let call = 0;
  const client = createDeliveryClient({
    baseUrl: 'https://studio.example',
    token,
    project: 'demo',
    channel: 'production',
    packageVersion: '0.2.0',
    bundledSnapshot: bundled,
    fetch: async () => {
      call += 1;
      if (call === 1) {
        return mockDeliveryResponse(200, bundled);
      }
      return mockDeliveryResponse(500, { error: { code: 'INTEGRITY' } });
    },
  });
  await client.get();
  const failed = await client.get();
  assert.equal(failed.source, 'cache');
});