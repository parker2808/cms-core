import { canonicalStringify } from '@parker2808/cms-core/release';

import { type Change, compareText } from './release-doc.ts';

// Flat diff of token documents for the Review and Releases screens (S5 P2; design R2.1). Pure.
// A value is its own string when it is a string; any other value is its canonical JSON.

export type DiffRow = {
  scope: string;
  key: string;
  name: string;
  mode: 'light' | 'dark';
  before: string | null;
  after: string | null;
};

const MODES = ['light', 'dark'] as const;

function valuesOf(doc: unknown): Record<string, unknown> {
  if (typeof doc !== 'object' || doc === null) return {};
  const values = (doc as { values?: unknown }).values;
  if (typeof values !== 'object' || values === null) return {};
  return values as Record<string, unknown>;
}

function modeText(values: Record<string, unknown>, name: string, mode: 'light' | 'dark'): string | null {
  if (!Object.hasOwn(values, name)) return null;
  const modes = values[name];
  if (typeof modes !== 'object' || modes === null || !Object.hasOwn(modes, mode)) return null;
  const value = (modes as Record<string, unknown>)[mode];
  return typeof value === 'string' ? value : canonicalStringify(value);
}

export function diffDocs(scope: string, key: string, before: unknown, after: unknown): DiffRow[] {
  const beforeValues = valuesOf(before);
  const afterValues = valuesOf(after);
  const names = [...new Set([...Object.keys(beforeValues), ...Object.keys(afterValues)])].sort(
    compareText,
  );
  const rows: DiffRow[] = [];
  for (const name of names) {
    for (const mode of MODES) {
      const beforeText = modeText(beforeValues, name, mode);
      const afterText = modeText(afterValues, name, mode);
      if (beforeText !== afterText) {
        rows.push({ scope, key, name, mode, before: beforeText, after: afterText });
      }
    }
  }
  return rows;
}

export function diffChanges(changes: Change[]): DiffRow[] {
  return changes.flatMap((change) => diffDocs(change.scope, change.key, change.before, change.after));
}
