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
      const css = FONT_STACK_CSS[validated] ?? FONT_STACK_CSS['system-sans'];
      assertSafeCssScalar(css ?? '');
      return css ?? '';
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
    const shadow = shadowValueSchema.parse(validated);
    const color = colorValueSchema.parse(shadow.color);
    assertSafeCssScalar(color);
    const rendered = `${shadow.offsetX.value}px ${shadow.offsetY.value}px ${shadow.blur.value}px ${shadow.spread.value}px ${color}`;
    assertSafeCssScalar(rendered);
    return rendered;
  }
  throw new TokenCssSafetyError('UNSUPPORTED_SCALAR', 'unsupported scalar');
}

export function renderTokenCss(tokens: ResolvedTokens, schema: TokenSchema = TOKEN_SCHEMA): string {
  const lightDecls: string[] = [];
  const darkDecls: string[] = [];
  for (const name of Object.keys(schema)) {
    const entry = tokens[name];
    const schemaEntry = schema[name];
    if (!entry || !schemaEntry) continue;
    assertSafeCssIdentifier(name);
    const lightCss = renderValidatedValue(schemaEntry, entry.light);
    const darkCss = renderValidatedValue(schemaEntry, entry.dark);
    lightDecls.push(`--${name}:${lightCss}`);
    darkDecls.push(`--${name}:${darkCss}`);
  }
  return `:root{${lightDecls.join(';')}}[data-theme=dark]{${darkDecls.join(';')}}`;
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