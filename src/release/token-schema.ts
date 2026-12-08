import { TOKEN_SCHEMA_BUILTINS } from './builtins.generated';

export const TOKEN_GROUPS = [
  'color',
  'typography',
  'spacing',
  'radius',
  'shadow',
  'motion',
] as const;

export type TokenGroup = (typeof TOKEN_GROUPS)[number];
export type TokenType = 'color' | 'fontStack' | 'length' | 'duration' | 'shadow';

export type TokenSchemaEntry = {
  type: TokenType;
  group: TokenGroup;
  min?: number;
  max?: number;
};

export type TokenSchema = Readonly<Record<string, TokenSchemaEntry>>;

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

export function listBuilderTokenNamesFromThemeCss(css: string): string[] {
  const light = blockBody(css, '.cms-core');
  const names = new Set<string>();
  for (const match of light.matchAll(/--(builder-[\w-]+)\s*:/g)) {
    names.add(match[1] ?? '');
  }
  return [...names].filter(Boolean).sort();
}

function inferTokenType(name: string, rawValue: string): TokenSchemaEntry {
  if (name.startsWith('builder-font-')) {
    return { type: 'fontStack', group: 'typography' };
  }
  if (name.startsWith('builder-space-')) {
    return { type: 'length', group: 'spacing', min: 0, max: 96 };
  }
  if (name.startsWith('builder-radius')) {
    return { type: 'length', group: 'radius', min: 0, max: 48 };
  }
  if (name.startsWith('builder-motion-')) {
    return { type: 'duration', group: 'motion', min: 0, max: 1000 };
  }
  if (name === 'builder-shadow') {
    return { type: 'shadow', group: 'shadow' };
  }
  const trimmed = rawValue.trim();
  if (/^#[\da-f]{3,8}$/i.test(trimmed) || trimmed.startsWith('rgb')) {
    return { type: 'color', group: 'color' };
  }
  return { type: 'color', group: 'color' };
}

export function buildTokenSchemaFromThemeCss(css: string): TokenSchema {
  const light = blockBody(css, '.cms-core');
  const entries: Record<string, TokenSchemaEntry> = {};
  for (const match of light.matchAll(/--(builder-[\w-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (!name || value === undefined) continue;
    entries[name] = inferTokenType(name, value);
  }
  return Object.freeze(entries);
}

export const TOKEN_SCHEMA: TokenSchema = TOKEN_SCHEMA_BUILTINS;

export function defineTokenSchema(schema: Record<string, TokenSchemaEntry>): TokenSchema {
  return Object.freeze({ ...schema });
}