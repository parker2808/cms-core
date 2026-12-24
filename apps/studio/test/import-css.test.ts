import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  readPackageTokenDefaults,
  renderTokenCss,
  type TokenValue,
} from '@parker2808/cms-core/release';

import { IMPORT_CSS_MAX_LENGTH, parseImportCss } from '../src/server/tokens/import-css.ts';

// Literal copy of the light and dark blocks of src/theme/theme.css (not read at test time).
const THEME_CSS = `
.cms-core {
  min-height: 100dvh;
  --builder-chrome: #f7f8fa;
  --builder-surface: #fff;
  --builder-text: #1b2738;
  --builder-accent-text: #fff;
  --builder-font-body:
    ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  --builder-font-display:
    ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  --builder-font-mono: ui-monospace, SFMono-Regular, Menlo, monospace;
  --builder-space-1: 4px;
  --builder-radius-sm: 8px;
  --builder-shadow: 0 20px 55px rgb(21 37 62 / 10%);
  --builder-motion-fast: 140ms;
  color: var(--builder-text);
  font: 400 14px/1.5 var(--builder-font-body);
  color-scheme: light;
}

:where([data-theme='dark']) .cms-core,
.dark .cms-core:not([data-theme]),
.cms-core[data-theme='dark'] {
  --builder-chrome: #171c26;
  --builder-text: #f1f4f9;
  --builder-focus-contrast: #0b1220;
  --builder-shadow: 0 22px 65px rgb(0 0 0 / 25%);
  color-scheme: dark;
}
`;

const DARK_SELECTORS = [
  "[data-theme='dark']",
  '[data-theme=dark]',
  '[data-theme="dark"]',
  '.dark',
  ":where([data-theme='dark']) .cms-core",
  '.dark .cms-core:not([data-theme])',
  ".cms-core[data-theme='dark']",
  ":where([data-theme='dark']) .cms-core.cms-core",
  '.dark .cms-core.cms-core:not([data-theme])',
  ".cms-core.cms-core[data-theme='dark']",
];

const LIGHT_SELECTORS = [':root', '.cms-core', '.cms-core.cms-core'];

function tokenNamed(result: ReturnType<typeof parseImportCss>, name: string) {
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('expected ok');
  return result.tokens.find((token) => token.name === name);
}

test('P10: theme.css light and dark blocks import with the package validators', () => {
  const result = parseImportCss(THEME_CSS);
  assert.equal(tokenNamed(result, 'builder-chrome')?.light, '#f7f8fa');
  assert.equal(tokenNamed(result, 'builder-chrome')?.dark, '#171c26');
  // 3-digit hex expands to 6 digits before validation.
  assert.equal(tokenNamed(result, 'builder-surface')?.light, '#ffffff');
  assert.equal(tokenNamed(result, 'builder-accent-text')?.light, '#ffffff');
  assert.equal(tokenNamed(result, 'builder-text')?.dark, '#f1f4f9');
  assert.equal(tokenNamed(result, 'builder-focus-contrast')?.dark, '#0b1220');
  assert.deepEqual(tokenNamed(result, 'builder-space-1')?.light, { value: 4, unit: 'px' });
  assert.deepEqual(tokenNamed(result, 'builder-radius-sm')?.light, { value: 8, unit: 'px' });
  assert.equal(tokenNamed(result, 'builder-motion-fast')?.light, 140);
});

test('P10: font stacks map to package enums after comma and whitespace normalisation', () => {
  const result = parseImportCss(THEME_CSS);
  assert.equal(tokenNamed(result, 'builder-font-body')?.light, 'system-sans');
  assert.equal(tokenNamed(result, 'builder-font-display')?.light, 'system-sans');
  assert.equal(tokenNamed(result, 'builder-font-mono')?.light, 'system-mono');

  const spaced = parseImportCss(
    ':root{--builder-font-body: ui-serif , Georgia , Cambria , \'Times New Roman\' , serif}',
  );
  assert.equal(tokenNamed(spaced, 'builder-font-body')?.light, 'system-serif');

  const unknown = parseImportCss(':root{--builder-font-body: Arial, sans-serif}');
  assert.equal(tokenNamed(unknown, 'builder-font-body'), undefined);
});

test('S4 P2: oklch(. . .) is refused by the package validator, so the parser ignores it', () => {
  const result = parseImportCss(
    ':root{--builder-accent: oklch(. . .); --builder-text: oklch(0.2 0.02 260)}',
  );
  assert.equal(tokenNamed(result, 'builder-accent'), undefined);
  assert.equal(tokenNamed(result, 'builder-text')?.light, 'oklch(0.2 0.02 260)');
  assert.ok(result.ok && result.ignored.includes('builder-accent'));
});

test('P10: shadow tokens are ignored and listed; ordinary declarations are skipped silently', () => {
  const result = parseImportCss(THEME_CSS);
  assert.equal(tokenNamed(result, 'builder-shadow'), undefined);
  assert.ok(result.ok && result.ignored.includes('builder-shadow'));
  assert.ok(result.ok && !result.ignored.includes('color'));
  assert.ok(result.ok && !result.ignored.includes('font'));
});

test('P10: dark-only entries are returned without a light value', () => {
  const result = parseImportCss("[data-theme='dark'] { --builder-text: #ffffff; }");
  assert.deepEqual(tokenNamed(result, 'builder-text'), { name: 'builder-text', dark: '#ffffff' });
});

test('P10: every light and dark selector form is accepted in its own mode', () => {
  for (const selector of LIGHT_SELECTORS) {
    const result = parseImportCss(`${selector} { --builder-text: #111111; }`);
    assert.equal(tokenNamed(result, 'builder-text')?.light, '#111111', selector);
    assert.equal(tokenNamed(result, 'builder-text')?.dark, undefined, selector);
  }
  for (const selector of DARK_SELECTORS) {
    const result = parseImportCss(`${selector} { --builder-text: #111111; }`);
    assert.equal(tokenNamed(result, 'builder-text')?.dark, '#111111', selector);
    assert.equal(tokenNamed(result, 'builder-text')?.light, undefined, selector);
  }
});

test('P10: a selector list is accepted only when every member has the same mode', () => {
  const mixed = parseImportCss(':root, .dark { --builder-text: #111111; }');
  assert.equal(tokenNamed(mixed, 'builder-text'), undefined);
  assert.ok(mixed.ok && mixed.ignored.length === 1);

  const unknownMember = parseImportCss(':root, .other { --builder-text: #111111; }');
  assert.equal(tokenNamed(unknownMember, 'builder-text'), undefined);

  const attributeDark = parseImportCss(
    ':where([data-theme="dark"]) .cms-core, .dark .cms-core:not([data-theme]) { --builder-text: #111111; }',
  );
  assert.equal(tokenNamed(attributeDark, 'builder-text')?.dark, '#111111');
});

test('P10: names are checked against the schema, never prototype keys', () => {
  const result = parseImportCss(
    ':root{--constructor: #111111; --__proto__: #222222; --toString: #333333; --hasOwnProperty: #444444}',
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.tokens, []);
  assert.deepEqual(result.ignored, ['constructor', '__proto__', 'toString', 'hasOwnProperty']);
});

test('P10: values outside the schema types and bounds are rejected', () => {
  const cases: Array<[string, string]> = [
    ['builder-text', 'url(https://example.com/x.png)'],
    ['builder-text', '#ggg'],
    ['builder-text', 'rgb(1 2 3)'],
    ['builder-text', '#111111 !important'],
    ['builder-space-1', '4em'],
    ['builder-space-1', '999px'],
    ['builder-space-1', '#111111'],
    ['builder-motion-fast', '1001ms'],
    ['builder-motion-fast', '140'],
    ['builder-font-body', 'sans-serif'],
  ];
  for (const [name, value] of cases) {
    const result = parseImportCss(`:root{--${name}: ${value}}`);
    assert.equal(tokenNamed(result, name), undefined, `${name}: ${value}`);
  }
});

test('P10: valid edge values are accepted, and invalid declarations do not override valid ones', () => {
  const result = parseImportCss(
    ':root{--builder-space-1: 0px; --builder-radius: 48px; --builder-motion-normal: 0ms; --builder-text: #111111; --builder-text: nope}',
  );
  assert.deepEqual(tokenNamed(result, 'builder-space-1')?.light, { value: 0, unit: 'px' });
  assert.deepEqual(tokenNamed(result, 'builder-radius')?.light, { value: 48, unit: 'px' });
  assert.equal(tokenNamed(result, 'builder-motion-normal')?.light, 0);
  assert.equal(tokenNamed(result, 'builder-text')?.light, '#111111');

  const later = parseImportCss(':root{--builder-text: #111111; --builder-text: #222222}');
  assert.equal(tokenNamed(later, 'builder-text')?.light, '#222222');
});

test('P10: at-rules, imports, url() and style-breaking text are never accepted', () => {
  const atImport = parseImportCss('@import url(https://example.com/a.css); :root{--builder-text:#111111}');
  assert.equal(tokenNamed(atImport, 'builder-text')?.light, '#111111');
  assert.ok(atImport.ok && atImport.ignored.includes('@import url(https://example.com/a.css)'));

  const media = parseImportCss('@media (min-width: 1px) { :root{--builder-text:#111111} }');
  assert.equal(tokenNamed(media, 'builder-text'), undefined);

  const breakout = parseImportCss(':root{--builder-text: #111111</style><script>x()</script>}');
  assert.equal(tokenNamed(breakout, 'builder-text'), undefined);

  const semicolonBrace = parseImportCss(':root{--builder-text: #111111;}; .dark{--builder-text: #222222;}');
  assert.equal(tokenNamed(semicolonBrace, 'builder-text')?.light, '#111111');
  assert.equal(tokenNamed(semicolonBrace, 'builder-text')?.dark, '#222222');
});

test('P10: comments are removed and an unclosed comment hides the rest', () => {
  const commented = parseImportCss('/* :root{--builder-text:#000000} */ :root{--builder-text:#111111}');
  assert.equal(tokenNamed(commented, 'builder-text')?.light, '#111111');

  const unclosed = parseImportCss(':root{--builder-text:#111111} /* :root{--builder-space-1:4px}');
  assert.equal(tokenNamed(unclosed, 'builder-text')?.light, '#111111');
  assert.equal(tokenNamed(unclosed, 'builder-space-1'), undefined);
});

test('P10: an unclosed block is ignored and nested rules are not imported', () => {
  const unclosed = parseImportCss(':root{--builder-text:#111111;');
  assert.equal(tokenNamed(unclosed, 'builder-text'), undefined);

  const nested = parseImportCss(':root{--builder-text:#111111; .x{--builder-space-1:4px}}');
  assert.equal(tokenNamed(nested, 'builder-text'), undefined);
  assert.equal(tokenNamed(nested, 'builder-space-1'), undefined);
});

test('P10: input longer than 60000 characters is refused, exactly 60000 is accepted', () => {
  assert.equal(IMPORT_CSS_MAX_LENGTH, 60000);
  assert.deepEqual(parseImportCss(' '.repeat(IMPORT_CSS_MAX_LENGTH + 1)), {
    ok: false,
    reason: 'too_long',
  });
  assert.equal(parseImportCss(' '.repeat(IMPORT_CSS_MAX_LENGTH)).ok, true);
});

test('P10: ignored names are capped at 100 entries and 80 characters, with the true count', () => {
  const rules = Array.from({ length: 150 }, (_, index) => `--x${index}-${'a'.repeat(120)}: 1px;`);
  const result = parseImportCss(`:root{${rules.join('')}}`);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.ignoredCount, 150);
  assert.equal(result.ignored.length, 100);
  assert.ok(result.ignored.every((entry) => entry.length <= 80));
});

test('P10: pathological input returns quickly', () => {
  const inputs = [
    '{'.repeat(IMPORT_CSS_MAX_LENGTH),
    '}'.repeat(IMPORT_CSS_MAX_LENGTH),
    '/*'.repeat(IMPORT_CSS_MAX_LENGTH / 2),
    `${'{'.repeat(30000)}${'}'.repeat(30000)}`,
    `:root{${'--builder-text:#111111;'.repeat(2500)}`,
    `:root{--builder-text: ${' '.repeat(50000)}#111111}`,
    `${'@a;'.repeat(15000)}`,
    '"'.repeat(IMPORT_CSS_MAX_LENGTH),
    '"a'.repeat(IMPORT_CSS_MAX_LENGTH / 2),
    '"a\n'.repeat(IMPORT_CSS_MAX_LENGTH / 3),
    '\\"'.repeat(IMPORT_CSS_MAX_LENGTH / 2),
    `.a{content:"\n${':root{--builder-text:#111111;'.repeat(2000)}`,
    `:root{content:"${'--builder-text:#111111;'.repeat(2500)}`,
    `.a{content:"${'{'.repeat(30000)}`,
  ];
  for (const input of inputs) {
    const started = performance.now();
    const result = parseImportCss(input);
    const elapsed = performance.now() - started;
    assert.equal(result.ok, true);
    assert.ok(elapsed < 1000, `took ${elapsed.toFixed(0)} ms`);
  }
});

test('P10: font stacks rendered by the package round-trip to their enums (drift check)', () => {
  const rendered = renderTokenCss({
    'builder-font-body': { light: 'system-serif', dark: 'system-serif' },
    'builder-font-display': { light: 'system-mono', dark: 'system-mono' },
    'builder-font-mono': { light: 'system-sans', dark: 'system-sans' },
  } as Parameters<typeof renderTokenCss>[0]);
  const result = parseImportCss(rendered);
  assert.equal(tokenNamed(result, 'builder-font-body')?.light, 'system-serif');
  assert.equal(tokenNamed(result, 'builder-font-body')?.dark, 'system-serif');
  assert.equal(tokenNamed(result, 'builder-font-display')?.light, 'system-mono');
  assert.equal(tokenNamed(result, 'builder-font-mono')?.light, 'system-sans');
});

// S4 P1: real renderer output (light, dark, a dark font, motion and a rem shadow) parses back.
// The reduced-motion block is an at-rule, so it is listed as ignored, not imported.
test('S4 P1: renderTokenCss output round-trips through the parser', () => {
  const defaults = readPackageTokenDefaults();
  const baseShadow = defaults['builder-shadow']?.light as Extract<TokenValue, { color: string }>;
  const tokens = {
    ...defaults,
    'builder-text': { light: '#101010', dark: '#eeeeee' },
    'builder-font-body': { light: defaults['builder-font-body']?.light, dark: 'system-serif' },
    'builder-motion-fast': { light: 300, dark: 300 },
    'builder-shadow': {
      light: { ...baseShadow, offsetY: { value: 1.25, unit: 'rem' as const } },
      dark: defaults['builder-shadow']?.dark,
    },
  } as Parameters<typeof renderTokenCss>[0];
  const result = parseImportCss(renderTokenCss(tokens));
  assert.equal(result.ok, true);
  assert.equal(tokenNamed(result, 'builder-text')?.light, '#101010');
  assert.equal(tokenNamed(result, 'builder-text')?.dark, '#eeeeee');
  assert.equal(tokenNamed(result, 'builder-font-body')?.dark, 'system-serif');
  assert.equal(tokenNamed(result, 'builder-motion-fast')?.light, 300);
  assert.equal(tokenNamed(result, 'builder-motion-fast')?.dark, 300);
  assert.ok(result.ok && result.ignored.includes('builder-shadow'));
  assert.ok(result.ok && result.ignored.some((label) => label.startsWith('@media')));
});

// Review P2: quoted strings are data, not syntax (braces, semicolons and comment markers).
test('P10 review: a quoted string cannot close a block or open a fake one', () => {
  const fakeRoot = parseImportCss('.x::before{content:"} :root{--builder-text:#000000;"}');
  assert.deepEqual(fakeRoot.ok && fakeRoot.tokens, []);

  const fakeLight = parseImportCss('.dark{content:"} .cms-core{--builder-text:#ffffff;"}');
  assert.equal(tokenNamed(fakeLight, 'builder-text'), undefined);

  const fakeDeclaration = parseImportCss(':root{--x-note:"a;--builder-text:#000000;"}');
  assert.deepEqual(fakeDeclaration.ok && fakeDeclaration.tokens, []);
  assert.ok(fakeDeclaration.ok && fakeDeclaration.ignored.includes('x-note'));
});

test('P10 review: a quoted brace in a selector does not split the top-level rule', () => {
  const result = parseImportCss(
    ':root{--builder-text:#111111} a[x="{"]{color:red} .dark{--builder-text:#eeeeee}',
  );
  assert.equal(tokenNamed(result, 'builder-text')?.light, '#111111');
  assert.equal(tokenNamed(result, 'builder-text')?.dark, '#eeeeee');
});

test('P10 review: a quoted attribute with /* in it does not start a comment', () => {
  const result = parseImportCss(
    ':root{--builder-text:#111111} input[accept="image/*"]{color:red} .dark{--builder-text:#eeeeee}',
  );
  assert.equal(tokenNamed(result, 'builder-text')?.light, '#111111');
  assert.equal(tokenNamed(result, 'builder-text')?.dark, '#eeeeee');
});

test('P10 review: a quoted brace inside a dark block does not hide its declarations', () => {
  const result = parseImportCss('.dark{content:"}"; --builder-text:#eeeeee}');
  assert.equal(tokenNamed(result, 'builder-text')?.dark, '#eeeeee');
  assert.equal(tokenNamed(result, 'builder-text')?.light, undefined);

  const opening = parseImportCss('.a{content:"{"} :root{--builder-text:#111111}');
  assert.equal(tokenNamed(opening, 'builder-text')?.light, '#111111');
});

test('P10 review: an unterminated string ends at its newline; escapes keep a string open', () => {
  const unterminated = parseImportCss('.a{content:"x\n} :root{--builder-text:#111111}');
  assert.equal(tokenNamed(unterminated, 'builder-text')?.light, '#111111');

  const escaped = parseImportCss('.a{content:"\\"} :root{--builder-text:#111111}"} :root{--builder-space-1:4px}');
  assert.equal(tokenNamed(escaped, 'builder-text'), undefined);
  assert.deepEqual(tokenNamed(escaped, 'builder-space-1')?.light, { value: 4, unit: 'px' });
});

// Review P3: cheap rows, each chosen so its mutant turns a named row red.
test('P10 review: a value over 200 characters is ignored, 200 is accepted', () => {
  const at = parseImportCss(`:root{--builder-space-1: ${'0'.repeat(197)}4px}`);
  assert.deepEqual(tokenNamed(at, 'builder-space-1')?.light, { value: 4, unit: 'px' });
  const over = parseImportCss(`:root{--builder-space-1: ${'0'.repeat(198)}4px}`);
  assert.equal(tokenNamed(over, 'builder-space-1'), undefined);
});

test('P10 review: hex is lowercased and 3-digit hex expands', () => {
  const result = parseImportCss(':root{--builder-text: #ABCDEF; --builder-surface: #ABC}');
  assert.equal(tokenNamed(result, 'builder-text')?.light, '#abcdef');
  assert.equal(tokenNamed(result, 'builder-surface')?.light, '#aabbcc');
});

test('P10 review: selector whitespace, including newlines, collapses before matching', () => {
  const result = parseImportCss(
    ":where([data-theme='dark'])\n    .cms-core,\n  .dark   .cms-core:not([data-theme]) { --builder-text: #111111; }",
  );
  assert.equal(tokenNamed(result, 'builder-text')?.dark, '#111111');
});

test('P10 review: a stray } resets the statement so the next selector is read cleanly', () => {
  const result = parseImportCss('}:root{--builder-text:#111111}');
  assert.equal(tokenNamed(result, 'builder-text')?.light, '#111111');
});

test('P10 review: double-quoted font names import as the same stack', () => {
  const result = parseImportCss(
    ':root{--builder-font-body: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif}',
  );
  assert.equal(tokenNamed(result, 'builder-font-body')?.light, 'system-sans');
});

test('P10 review: url() values are ignored and listed (the validators also reject them)', () => {
  const result = parseImportCss(':root{--builder-font-body: url(https://example.com/f.woff2)}');
  assert.equal(tokenNamed(result, 'builder-font-body'), undefined);
  assert.ok(result.ok && result.ignored.includes('builder-font-body'));
});

// Review P3: a backslash outside a string escapes the next character, as in minified CSS.
test('P10 review: escaped characters outside strings do not start a string or end a rule', () => {
  const result = parseImportCss(
    String.raw`.after\:content-\[\'\'\]::after{content:''}:root{--builder-text:#111111}`,
  );
  assert.equal(tokenNamed(result, 'builder-text')?.light, '#111111');
});
