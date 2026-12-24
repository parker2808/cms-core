import {
  type ContrastIssue,
  contrastReport,
  lengthValueSchema,
  type ResolvedTokens,
  resolveTokens,
  shadowValueSchema,
  TOKEN_SCHEMA,
  tokenNameSchema,
  type TokenSchema,
  type TokenSchemaEntry,
  type TokenSetDoc,
  validatorForEntry,
} from '@parker2808/cms-core/release';
import { z } from 'zod';

import { REVISION_MAX } from '../projects/project-validation.ts';

// Pure token document logic for Part 4 (S4 P5; design section 3).
// No DB, route, Prisma or React import. Inputs are never mutated.
// Stored JSON is untrusted: sanitize before resolve, because resolveTokens throws on orphan names.

type TokenDocEntry = TokenSetDoc['values'][string];

export const TOKEN_VALUE_STRING_MAX = 64;

export type SanitizedDoc = {
  doc: TokenSetDoc;
  // Stored names that are not schema names (checked with Object.hasOwn, so `constructor` is an orphan).
  orphans: string[];
  // Schema names whose light value was dropped (whole entry) or whose dark value was dropped.
  // The literal '(document)' marks a malformed document; its values are all dropped.
  invalid: string[];
};

export type StoredTokens = {
  resolved: ResolvedTokens;
  shared: SanitizedDoc;
  project: SanitizedDoc;
};

export type ContrastByMode = {
  light: ContrastIssue[];
  dark: ContrastIssue[];
};

export type TokenSaveParse =
  | { ok: true; expectedRevision: number; doc: TokenSetDoc }
  | { ok: false; code: 'invalid' | 'duplicate_name' };

/** Marks a malformed stored document in `invalid` (S5 P3 reads it too). */
export const DOCUMENT_INVALID = '(document)';

function emptyDoc(): TokenSetDoc {
  return { schemaVersion: 1, values: {} };
}

function plainEntries(value: unknown): [string, unknown][] | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return Object.entries(value);
}

function sanitizeModes(
  raw: unknown,
  entry: TokenSchemaEntry,
): { value: TokenDocEntry; darkDropped: boolean } | null {
  const pairs = plainEntries(raw);
  if (!pairs) return null;
  if (pairs.some(([key]) => key !== 'light' && key !== 'dark')) return null;
  const modes = Object.fromEntries(pairs);
  const validator = validatorForEntry(entry);
  const light = validator.safeParse(modes.light);
  if (!light.success) return null;
  if (modes.dark === undefined) return { value: { light: light.data }, darkDropped: false };
  const dark = validator.safeParse(modes.dark);
  if (!dark.success) return { value: { light: light.data }, darkDropped: true };
  return { value: { light: light.data, dark: dark.data }, darkDropped: false };
}

// A missing row (undefined or null) is an empty document with nothing invalid (design: revision 0).
export function sanitizeStoredDoc(raw: unknown, schema: TokenSchema = TOKEN_SCHEMA): SanitizedDoc {
  if (raw === undefined || raw === null) return { doc: emptyDoc(), orphans: [], invalid: [] };
  const top = plainEntries(raw);
  const topValues = top ? Object.fromEntries(top) : undefined;
  const values = topValues ? plainEntries(topValues.values) : null;
  if (!topValues || topValues.schemaVersion !== 1 || !values) {
    return { doc: emptyDoc(), orphans: [], invalid: [DOCUMENT_INVALID] };
  }
  const orphans: string[] = [];
  const invalid: string[] = [];
  const kept: [string, TokenDocEntry][] = [];
  for (const [name, modes] of values) {
    if (!Object.hasOwn(schema, name)) {
      orphans.push(name);
      continue;
    }
    const entry = schema[name];
    const sanitized = entry ? sanitizeModes(modes, entry) : null;
    if (!sanitized) {
      invalid.push(name);
      continue;
    }
    kept.push([name, sanitized.value]);
    if (sanitized.darkDropped) invalid.push(name);
  }
  return { doc: { schemaVersion: 1, values: Object.fromEntries(kept) }, orphans, invalid };
}

// Dark order, as resolveTokens computes it (design section 3 prose): project.dark, project.light,
// shared.dark, shared.light, package.dark. A light-only project override wins over shared dark.
export function resolveStoredTokens(
  shared: unknown,
  project: unknown,
  schema: TokenSchema = TOKEN_SCHEMA,
): StoredTokens {
  const sharedDoc = sanitizeStoredDoc(shared, schema);
  const projectDoc = sanitizeStoredDoc(project, schema);
  return {
    resolved: resolveTokens(sharedDoc.doc, projectDoc.doc, schema),
    shared: sharedDoc,
    project: projectDoc,
  };
}

// Both modes are checked. A pair that passes in shared can fail in dark only after an override.
export function contrastByMode(resolved: ResolvedTokens): ContrastByMode {
  return {
    light: contrastReport(resolved, 'light'),
    dark: contrastReport(resolved, 'dark'),
  };
}

const tokenValueSchema = z.union([
  z.string().max(TOKEN_VALUE_STRING_MAX),
  z.number().int(),
  lengthValueSchema,
  shadowValueSchema,
]);

// Body for a PUT. Per-name type checks run after the strict shape check.
// Missing names keep the package or shared value; the doc is replaced, not merged.
export function parseTokenSaveBody(input: unknown, schema: TokenSchema = TOKEN_SCHEMA): TokenSaveParse {
  const body = z
    .object({
      expectedRevision: z.number().int().min(0).max(REVISION_MAX),
      tokens: z
        .array(
          z
            .object({
              name: tokenNameSchema(schema),
              light: tokenValueSchema,
              dark: tokenValueSchema.optional(),
            })
            .strict(),
        )
        .max(Object.keys(schema).length),
    })
    .strict()
    .safeParse(input);
  if (!body.success) return { ok: false, code: 'invalid' };

  const seen = new Set<string>();
  for (const token of body.data.tokens) {
    if (seen.has(token.name)) return { ok: false, code: 'duplicate_name' };
    seen.add(token.name);
  }

  const kept: [string, TokenDocEntry][] = [];
  for (const token of body.data.tokens) {
    const entry = schema[token.name];
    if (!entry) return { ok: false, code: 'invalid' };
    const validator = validatorForEntry(entry);
    const light = validator.safeParse(token.light);
    const dark = token.dark === undefined ? undefined : validator.safeParse(token.dark);
    if (!light.success || (dark !== undefined && !dark.success)) {
      return { ok: false, code: 'invalid' };
    }
    kept.push([token.name, dark?.success ? { light: light.data, dark: dark.data } : { light: light.data }]);
  }
  return {
    ok: true,
    expectedRevision: body.data.expectedRevision,
    doc: { schemaVersion: 1, values: Object.fromEntries(kept) },
  };
}
