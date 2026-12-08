import { PACKAGE_TOKEN_DEFAULTS_BUILTINS } from './builtins.generated';
import { CONTRAST_PAIRS, type ContrastPairKind } from './contrast-pairs';
import { assertSafeCssIdentifier, assertSafeCssScalar } from './css-safety';
import { TOKEN_SCHEMA, type TokenSchema } from './token-schema';
import {
  colorValueSchema,
  durationValueSchema,
  fontStackValueSchema,
  lengthValueSchema,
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

function renderValue(value: TokenValue): string {
  if (typeof value === 'string') {
    assertSafeCssScalar(value);
    if (colorValueSchema.safeParse(value).success) {
      return value;
    }
    if (fontStackValueSchema.safeParse(value).success) {
      const css = FONT_STACK_CSS[value] ?? FONT_STACK_CSS['system-sans'];
      assertSafeCssScalar(css ?? '');
      return css ?? '';
    }
    throw new Error('unsupported scalar');
  }
  if (durationValueSchema.safeParse(value).success) {
    const rendered = `${value}ms`;
    assertSafeCssScalar(rendered);
    return rendered;
  }
  if (lengthValueSchema.safeParse(value).success) {
    const length = lengthValueSchema.parse(value);
    const rendered = `${length.value}${length.unit}`;
    assertSafeCssScalar(rendered);
    return rendered;
  }
  const shadow = value as {
    offsetX: { value: number; unit: string };
    offsetY: { value: number; unit: string };
    blur: { value: number; unit: string };
    spread: { value: number; unit: string };
    color: string;
  };
  const rendered = `${shadow.offsetX.value}px ${shadow.offsetY.value}px ${shadow.blur.value}px ${shadow.spread.value}px ${shadow.color}`;
  assertSafeCssScalar(rendered);
  return rendered;
}

export function renderTokenCss(tokens: ResolvedTokens, schema: TokenSchema = TOKEN_SCHEMA): string {
  const lightDecls: string[] = [];
  const darkDecls: string[] = [];
  for (const name of Object.keys(schema)) {
    const entry = tokens[name];
    if (!entry) continue;
    assertSafeCssIdentifier(name);
    const lightCss = renderValue(entry.light);
    const darkCss = renderValue(entry.dark);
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

function luminance(hex: string): number {
  const normalized = hex.replace('#', '');
  const expanded =
    normalized.length === 3
      ? [...normalized].map((digit) => digit.repeat(2)).join('')
      : normalized;
  const rgb = expanded.match(/[\da-f]{2}/gi)?.map((part) => parseInt(part, 16) / 255);
  if (!rgb || rgb.length !== 3) return 0;
  const linear = rgb.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

function contrastRatio(foreground: string, background: string): number {
  if (!foreground.startsWith('#') || !background.startsWith('#')) return 21;
  const values = [luminance(foreground), luminance(background)].sort((left, right) => right - left);
  return ((values[0] ?? 0) + 0.05) / ((values[1] ?? 0) + 0.05);
}

function colorForContrast(value: TokenValue, mode: ResolvedMode, tokens: ResolvedTokens): string {
  const resolved = typeof value === 'string' && value.startsWith('#') ? value : undefined;
  if (resolved) return resolved;
  if (typeof value === 'string' && colorValueSchema.safeParse(value).success) return value;
  return mode === 'dark'
    ? ((tokens['builder-surface']?.dark as string) ?? '#000000')
    : ((tokens['builder-surface']?.light as string) ?? '#ffffff');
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
    const ratio = contrastRatio(fg, bg);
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