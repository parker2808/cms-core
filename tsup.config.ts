import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

import { defineConfig } from 'tsup';

function blockBody(css: string, selector: string): string {
  const marker = `${selector} {`;
  const start = css.indexOf(marker);
  if (start === -1) return '';
  const open = start + marker.length;
  let depth = 1;
  let index = open;
  while (index < css.length && depth > 0) {
    const char = css[index];
    if (char === '{') depth += 1;
    else if (char === '}') depth -= 1;
    index += 1;
  }
  return css.slice(open, index - 1);
}

function inferTokenType(name: string, rawValue: string) {
  if (name.startsWith('builder-font-')) return { type: 'fontStack', group: 'typography' };
  if (name.startsWith('builder-space-')) return { type: 'length', group: 'spacing', min: 0, max: 96 };
  if (name.startsWith('builder-radius')) return { type: 'length', group: 'radius', min: 0, max: 48 };
  if (name.startsWith('builder-motion-')) return { type: 'duration', group: 'motion', min: 0, max: 1000 };
  if (name === 'builder-shadow') return { type: 'shadow', group: 'shadow' };
  const trimmed = rawValue.trim();
  if (/^#[\da-f]{3,8}$/i.test(trimmed) || trimmed.startsWith('rgb')) return { type: 'color', group: 'color' };
  return { type: 'color', group: 'color' };
}

function buildTokenSchema(css: string) {
  const light = blockBody(css, '.cms-core');
  const entries: Record<string, ReturnType<typeof inferTokenType>> = {};
  for (const match of light.matchAll(/--(builder-[\w-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (!name || value === undefined) continue;
    entries[name] = inferTokenType(name, value);
  }
  return entries;
}

function expandHex(trimmed: string) {
  return /^#([\da-f]{3})$/i.test(trimmed) && trimmed.length === 4
    ? `#${[...trimmed.slice(1)].map((digit) => digit + digit).join('')}`
    : trimmed;
}

function parseLength(raw: string) {
  const match = /^(\d+(?:\.\d+)?)(px|rem)$/.exec(raw.trim());
  if (!match) return undefined;
  return { value: Number(match[1]), unit: match[2] };
}

function parseDuration(raw: string) {
  const match = /^(\d+)ms$/.exec(raw.trim());
  if (!match) return undefined;
  return Number(match[1]);
}

function parseAlpha(part: string) {
  const trimmed = part.trim();
  if (trimmed.endsWith('%')) {
    return Math.min(1, Math.max(0, Number(trimmed.slice(0, -1)) / 100));
  }
  return Math.min(1, Math.max(0, Number(trimmed)));
}

function blendRgbOverBackdrop(
  r: number,
  g: number,
  b: number,
  alpha: number,
  backdropHex: string,
) {
  const backdrop = backdropHex.replace('#', '');
  const br = parseInt(backdrop.slice(0, 2), 16);
  const bg = parseInt(backdrop.slice(2, 4), 16);
  const bb = parseInt(backdrop.slice(4, 6), 16);
  const mix = (fg: number, back: number) => alpha * fg + (1 - alpha) * back;
  const toByte = (value: number) => Math.round(value).toString(16).padStart(2, '0');
  return `#${toByte(mix(r, br))}${toByte(mix(g, bg))}${toByte(mix(b, bb))}`;
}

function parseShadowColor(raw: string, backdropHex: string) {
  const trimmed = raw.trim();
  const hex = expandHex(trimmed);
  if (/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  const rgb =
    /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([^)]+)\)$/i.exec(trimmed) ??
    /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\)$/i.exec(trimmed);
  if (!rgb) return undefined;
  const alpha = rgb[4] !== undefined ? parseAlpha(rgb[4]) : 1;
  return blendRgbOverBackdrop(
    Number(rgb[1]),
    Number(rgb[2]),
    Number(rgb[3]),
    alpha,
    backdropHex,
  );
}

function parseShadow(raw: string, backdropHex = '#ffffff') {
  const trimmed = raw.trim();
  const len = '(\\d+(?:\\.\\d+)?)(?:px)?';
  const four = new RegExp(`^${len}\\s+${len}\\s+${len}\\s+${len}\\s+(.+)$`, 'i').exec(trimmed);
  const three = four
    ? null
    : new RegExp(`^${len}\\s+${len}\\s+${len}\\s+(.+)$`, 'i').exec(trimmed);
  const match = four ?? three;
  if (!match) return undefined;
  const toLen = (value: string) => ({ value: Number(value), unit: 'px' as const });
  const color = parseShadowColor(match[match.length - 1] ?? '', backdropHex);
  if (!color) return undefined;
  if (four) {
    return {
      offsetX: toLen(four[1] ?? '0'),
      offsetY: toLen(four[2] ?? '0'),
      blur: toLen(four[3] ?? '0'),
      spread: toLen(four[4] ?? '0'),
      color,
    };
  }
  return {
    offsetX: toLen(three![1] ?? '0'),
    offsetY: toLen(three![2] ?? '0'),
    blur: toLen(three![3] ?? '0'),
    spread: { value: 0, unit: 'px' as const },
    color,
  };
}

function parsePackageValue(
  name: string,
  raw: string,
  schema: Record<string, { type: string }>,
  mode: 'light' | 'dark',
) {
  const entry = schema[name];
  if (!entry) return undefined;
  const trimmed = raw.trim();
  const shadowBackdrop = mode === 'dark' ? '#202735' : '#ffffff';
  switch (entry.type) {
    case 'color': {
      const expanded = expandHex(trimmed);
      return /^#[0-9a-f]{6}$/i.test(expanded) ? expanded : undefined;
    }
    case 'length':
      return parseLength(trimmed);
    case 'duration':
      return parseDuration(trimmed);
    case 'shadow':
      return parseShadow(trimmed, shadowBackdrop);
    case 'fontStack':
      return name.endsWith('-mono') ? 'system-mono' : 'system-sans';
    default:
      return undefined;
  }
}

function buildPackageDefaults(css: string, schema: Record<string, { type: string }>) {
  const lightBlock = blockBody(css, '.cms-core');
  const darkBlock =
    blockBody(css, ".cms-core[data-theme='dark']") ||
    blockBody(css, ":where([data-theme='dark']) .cms-core");
  const resolved: Record<string, { light: unknown; dark: unknown }> = {};
  for (const name of Object.keys(schema)) {
    const varPattern = new RegExp(`--${name}\\s*:\\s*([\\s\\S]*?);`, 'm');
    const lightMatch = varPattern.exec(lightBlock);
    const darkMatch = varPattern.exec(darkBlock);
    const lightRaw = lightMatch?.[1];
    if (!lightRaw) continue;
    const light = parsePackageValue(name, lightRaw, schema, 'light');
    if (light === undefined) continue;
    const darkParsed = darkMatch?.[1]
      ? parsePackageValue(name, darkMatch[1], schema, 'dark')
      : undefined;
    resolved[name] = { light, dark: darkParsed ?? light };
  }
  return resolved;
}

const releaseThemeCss = readFileSync('src/theme/theme.css', 'utf8');
const releaseSchema = buildTokenSchema(releaseThemeCss);
const releaseDefaults = buildPackageDefaults(releaseThemeCss, releaseSchema);
writeFileSync(
  'src/release/builtins.generated.ts',
  `// Generated from src/theme/theme.css on each build.\nexport const TOKEN_SCHEMA_BUILTINS = ${JSON.stringify(releaseSchema)} as const;\nexport const PACKAGE_TOKEN_DEFAULTS_BUILTINS = ${JSON.stringify(releaseDefaults)} as const;\n`,
);

export default defineConfig({
  entry: {
    contracts: 'src/contracts.ts',
    engine: 'src/engine.ts',
    tree: 'src/tree.ts',
    react: 'src/react.ts',
    'react/server': 'src/react/server.ts',
    release: 'src/release.ts',
    blocks: 'src/blocks.ts',
    'blocks/server': 'src/blocks-server.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  minify: true,
  splitting: false,
  external: [
    'react',
    'react-dom',
    'zod',
    'node:crypto',
    'unified',
    'remark-parse',
    'remark-rehype',
    'rehype-sanitize',
    'rehype-stringify',
    'unist-util-visit',
    'hast-util-sanitize',
  ],
  onSuccess: async () => {
    copyFileSync('src/theme/theme.css', 'dist/theme.css');
    for (const releaseBundle of ['dist/release.js', 'dist/release.cjs']) {
      const releaseOutput = readFileSync(releaseBundle, 'utf8');
      writeFileSync(
        releaseBundle,
        releaseOutput
          .replace(/from"crypto"/g, 'from"node:crypto"')
          .replace(/from "crypto"/g, 'from "node:crypto"')
          .replace(/require\("crypto"\)/g, 'require("node:crypto")'),
      );
    }
    const file = 'dist/react.cjs';
    const output = readFileSync(file, 'utf8');
    if (output.startsWith('"use strict";"use client";')) {
      writeFileSync(file, `"use client";${output.replace('"use client";', '')}`);
    }
  },
});