import { PACKAGE_TOKEN_DEFAULTS_BUILTINS } from './builtins.generated';
import { colorToContrastHex, contrastRatioFromHex } from './color-contrast';
import { CONTRAST_PAIRS, type ContrastPairKind } from './contrast-pairs';
import {
  assertSafeCssIdentifier,
  assertSafeCssScalar,
  TokenCssSafetyError,
} from './css-safety';
import { TOKEN_SCHEMA, type TokenSchema, type TokenSchemaEntry } from './token-schema';
import {
  colorValueSchema,
  durationValueSchema,
  fontStackValueSchema,
  lengthValueSchema,
  shadowValueSchema,
  type TokenSetDoc,
  tokenSetDocSchema,
  type TokenValue,
  validatorForEntry,
} from './token-values';

export type ResolvedMode = 'light' | 'dark';

export type ResolvedTokens = Readonly<
  Record<string, Readonly<{ light: TokenValue; dark: TokenValue }>>
>;

const FONT_STACK_CSS: Record<string, string> = {
  'system-sans':
    "ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
  'system-serif': "ui-serif,Georgia,Cambria,'Times New Roman',serif",
  'system-mono': 'ui-monospace,SFMono-Regular,Menlo,monospace',
};

export function readPackageTokenDefaults(schema: TokenSchema = TOKEN_SCHEMA): ResolvedTokens {
  const resolved: Record<string, { light: TokenValue; dark: TokenValue }> = {};
  for (const name of Object.keys(schema)) {
    const modes = PACKAGE_TOKEN_DEFAULTS_BUILTINS[name as keyof typeof PACKAGE_TOKEN_DEFAULTS_BUILTINS];
    if (!modes) continue;
    const entry = schema[name]!;
    const light = validatorForEntry(entry).parse(modes.light);
    const dark = validatorForEntry(entry).parse(modes.dark);
    resolved[name] = { light, dark };
  }
  return Object.freeze(resolved);
}

function layerValue(
  doc: TokenSetDoc | undefined,
  token: string,
  mode: ResolvedMode,
  schema: TokenSchema,
): TokenValue | undefined {
  if (!doc) return undefined;
  const modes = doc.values[token];
  if (!modes) return undefined;
  const candidate = mode === 'dark' ? (modes.dark ?? modes.light) : modes.light;
  const entry = schema[token];
  if (!entry) return undefined;
  const parsed = validatorForEntry(entry).safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

export function resolveTokens(
  shared?: TokenSetDoc,
  project?: TokenSetDoc,
  schema: TokenSchema = TOKEN_SCHEMA,
  packageDefaults: ResolvedTokens = readPackageTokenDefaults(schema),
): ResolvedTokens {
  if (shared) tokenSetDocSchema(schema).parse(shared);
  if (project) tokenSetDocSchema(schema).parse(project);
  const out: Record<string, { light: TokenValue; dark: TokenValue }> = {};
  for (const name of Object.keys(schema)) {
    const base = packageDefaults[name];
    if (!base) continue;
    const light =
      layerValue(project, name, 'light', schema) ??
      layerValue(shared, name, 'light', schema) ??
      base.light;
    const darkSource =
      layerValue(project, name, 'dark', schema) ??
      layerValue(shared, name, 'dark', schema) ??
      layerValue(project, name, 'light', schema) ??
      layerValue(shared, name, 'light', schema) ??
      base.dark;
    const dark = darkSource ?? light;
    validatorForEntry(schema[name]!).parse(light);
    validatorForEntry(schema[name]!).parse(dark);
    out[name] = { light, dark };
  }
  return Object.freeze(out);
}

function renderLength(length: { value: number; unit: 'px' | 'rem' }): string {
  return `${length.value}${length.unit}`;
}

function renderValidatedValue(entry: TokenSchemaEntry, value: TokenValue): string {
  if (typeof value === 'string') {
    assertSafeCssScalar(value);
  }
  if (typeof value === 'object' && value !== null && 'color' in value) {
    const shadowColor = (value as { color: unknown }).color;
    if (typeof shadowColor === 'string') {
      assertSafeCssScalar(shadowColor);
    }
  }
  const validated = validatorForEntry(entry).parse(value);
  if (typeof validated === 'string') {
    assertSafeCssScalar(validated);
    if (colorValueSchema.safeParse(validated).success) {
      return validated;
    }
    if (fontStackValueSchema.safeParse(validated).success) {
      // `validated` is one of the three enum keys here, so the lookup always hits.
      const css = FONT_STACK_CSS[validated] ?? '';
      assertSafeCssScalar(css);
      return css;
    }
    throw new TokenCssSafetyError('UNSUPPORTED_SCALAR', 'unsupported scalar');
  }
  if (durationValueSchema.safeParse(validated).success) {
    const rendered = `${validated}ms`;
    assertSafeCssScalar(rendered);
    return rendered;
  }
  if (lengthValueSchema.safeParse(validated).success) {
    const length = lengthValueSchema.parse(validated);
    const rendered = `${length.value}${length.unit}`;
    assertSafeCssScalar(rendered);
    return rendered;
  }
  if (shadowValueSchema.safeParse(validated).success) {
    // shadowValueSchema already validated `color` as a colour string, so no second parse.
    const shadow = shadowValueSchema.parse(validated);
    const color = shadow.color;
    assertSafeCssScalar(color);
    // Each length keeps its own unit (S4 P1: rem was printed as px).
    const rendered = `${renderLength(shadow.offsetX)} ${renderLength(shadow.offsetY)} ${renderLength(shadow.blur)} ${renderLength(shadow.spread)} ${color}`;
    assertSafeCssScalar(rendered);
    return rendered;
  }
  throw new TokenCssSafetyError('UNSUPPORTED_SCALAR', 'unsupported scalar');
}

// S4 P1 (owner-approved D2). theme.css declares every token on `.cms-core` itself, so output
// must target that element; `:root` lost to it. Each light selector doubles the class to beat
// theme.css's `.cms-core` (0,1,0). The dark selectors are theme.css's three dark forms with the
// class doubled, so they beat theme.css in any cascade order. Light is emitted before dark, and
// the reduced-motion block comes last.
const LIGHT_SELECTOR = '.cms-core.cms-core';
const DARK_SELECTOR =
  ':where([data-theme=dark]) .cms-core.cms-core,.dark .cms-core.cms-core:not([data-theme]),.cms-core.cms-core[data-theme=dark]';

export function renderTokenCss(tokens: ResolvedTokens, schema: TokenSchema = TOKEN_SCHEMA): string {
  const defaults = readPackageTokenDefaults(schema);
  const light: string[] = [];
  const dark: string[] = [];
  const motion: string[] = [];
  for (const name of Object.keys(schema)) {
    const entry = tokens[name];
    const schemaEntry = schema[name];
    if (!entry || !schemaEntry) continue;
    assertSafeCssIdentifier(name);
    const lightCss = renderValidatedValue(schemaEntry, entry.light);
    const darkCss = renderValidatedValue(schemaEntry, entry.dark);
    // A name with no package default counts as changed in both modes.
    const base = defaults[name];
    const lightChanged = lightCss !== (base && renderValidatedValue(schemaEntry, base.light));
    const darkChanged = darkCss !== (base && renderValidatedValue(schemaEntry, base.dark));
    if (lightChanged) light.push(`--${name}:${lightCss}`);
    // Dark is also emitted whenever light is, so a light override cannot leak into dark mode.
    if (lightChanged || darkChanged) {
      dark.push(`--${name}:${darkCss}`);
      if (schemaEntry.group === 'motion') motion.push(`--${name}:0ms`);
    }
  }
  // Dark and doubled light outrank theme.css's reduced-motion rule, so motion is zeroed again
  // here for every selector this output uses. The block is last.
  return [
    light.length > 0 && `${LIGHT_SELECTOR}{${light.join(';')}}`,
    dark.length > 0 && `${DARK_SELECTOR}{${dark.join(';')}}`,
    motion.length > 0 &&
      `@media (prefers-reduced-motion: reduce){${LIGHT_SELECTOR},${DARK_SELECTOR}{${motion.join(';')}}}`,
  ]
    .filter(Boolean)
    .join('');
}

export type ContrastIssue = {
  pair: { fg: string; bg: string; kind: ContrastPairKind };
  ratio: number;
  severity: 'block' | 'warn';
};

function colorForContrast(value: TokenValue, mode: ResolvedMode, tokens: ResolvedTokens): string {
  if (typeof value === 'string') {
    const hex = colorToContrastHex(value);
    if (hex) return hex;
  }
  if (shadowValueSchema.safeParse(value).success) {
    const shadow = shadowValueSchema.parse(value);
    const hex = colorToContrastHex(shadow.color);
    if (hex) return hex;
  }
  return mode === 'dark'
    ? colorToContrastHex((tokens['builder-surface']?.dark as string) ?? '#000000') ?? '#000000'
    : colorToContrastHex((tokens['builder-surface']?.light as string) ?? '#ffffff') ?? '#ffffff';
}

export function contrastReport(
  tokens: ResolvedTokens,
  mode: ResolvedMode = 'light',
): ContrastIssue[] {
  const issues: ContrastIssue[] = [];
  for (const pair of CONTRAST_PAIRS) {
    const fgEntry = tokens[pair.fg]?.[mode];
    const bgEntry = tokens[pair.bg]?.[mode];
    if (!fgEntry || !bgEntry) continue;
    const fg = colorForContrast(fgEntry, mode, tokens);
    const bg = colorForContrast(bgEntry, mode, tokens);
    const ratio = contrastRatioFromHex(fg, bg);
    const threshold = pair.kind === 'text' ? 4.5 : 3;
    if (ratio < threshold) {
      issues.push({
        pair,
        ratio,
        severity: pair.kind === 'text' ? 'block' : 'warn',
      });
    }
  }
  return issues;
}