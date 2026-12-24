import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readPackageTokenDefaults, TOKEN_SCHEMA } from '@parker2808/cms-core/release';

import {
  contrastByMode,
  parseTokenSaveBody,
  resolveStoredTokens,
  sanitizeStoredDoc,
} from '../src/server/tokens/token-doc.ts';

const TEXT = 'builder-text';
const SURFACE = 'builder-surface';
const SPACE = 'builder-space-1';

function parse(input: unknown) {
  return parseTokenSaveBody(input);
}

test('T1: orphan and wrong-typed entries are separated and never throw', () => {
  const raw = {
    schemaVersion: 1,
    values: {
      'builder-gone': { light: '#ffffff' },
      [SPACE]: { light: '#ffffff' },
      [TEXT]: { light: '#101010' },
    },
  };
  const sanitized = sanitizeStoredDoc(raw);
  assert.deepEqual(sanitized.orphans, ['builder-gone']);
  assert.deepEqual(sanitized.invalid, [SPACE]);
  assert.deepEqual(sanitized.doc.values, { [TEXT]: { light: '#101010' } });
  assert.doesNotThrow(() => resolveStoredTokens(raw, undefined));

  // The project layer is sanitized too: resolveTokens would throw on the raw orphan.
  assert.doesNotThrow(() => resolveStoredTokens(undefined, raw));
  const projectOnly = resolveStoredTokens(undefined, raw);
  assert.deepEqual(projectOnly.project.orphans, ['builder-gone']);
  assert.deepEqual(projectOnly.project.invalid, [SPACE]);
  assert.equal(projectOnly.resolved[TEXT]?.light, '#101010');
});

test('T2: names found on Object.prototype are orphans, not tokens', () => {
  // JSON.parse makes __proto__ an own key, the way a stored row would arrive.
  const raw = JSON.parse(
    '{"schemaVersion":1,"values":{"constructor":{"light":"#000000"},"__proto__":{"light":"#000000"},"toString":{"light":"#000000"}}}',
  );
  const sanitized = sanitizeStoredDoc(raw);
  assert.deepEqual(sanitized.orphans, ['constructor', '__proto__', 'toString']);
  assert.deepEqual(sanitized.doc.values, {});
  assert.doesNotThrow(() => resolveStoredTokens(raw, undefined));
});

test('T3: each name checks its own type, and a bad dark drops only dark', () => {
  const raw = {
    schemaVersion: 1,
    values: {
      [TEXT]: { light: { value: 4, unit: 'px' } },
      [SPACE]: { light: '#202020' },
      [SURFACE]: { light: '#ffffff', dark: 4 },
    },
  };
  const sanitized = sanitizeStoredDoc(raw);
  assert.deepEqual(sanitized.doc.values, { [SURFACE]: { light: '#ffffff' } });
  assert.deepEqual(sanitized.invalid, [TEXT, SPACE, SURFACE]);

  const length = sanitizeStoredDoc({
    schemaVersion: 1,
    values: { [SPACE]: { light: { value: 4, unit: 'px' }, dark: { value: 8, unit: 'rem' } } },
  });
  assert.deepEqual(length.invalid, []);
  assert.deepEqual(length.doc.values, {
    [SPACE]: { light: { value: 4, unit: 'px' }, dark: { value: 8, unit: 'rem' } },
  });

  const outOfBounds = sanitizeStoredDoc({
    schemaVersion: 1,
    values: { [SPACE]: { light: { value: 200, unit: 'px' } } },
  });
  assert.deepEqual(outOfBounds.invalid, [SPACE]);
});

test('T3: an unknown key in a stored mode drops the whole name, not only that key', () => {
  const extraLight = sanitizeStoredDoc({
    schemaVersion: 1,
    values: { [TEXT]: { light: '#000000', extra: 1 }, [SURFACE]: { light: '#ffffff' } },
  });
  assert.deepEqual(extraLight.doc.values, { [SURFACE]: { light: '#ffffff' } });
  assert.deepEqual(extraLight.invalid, [TEXT]);

  const extraDark = sanitizeStoredDoc({
    schemaVersion: 1,
    values: { [TEXT]: { light: '#000000', dark: '#ffffff', extra: 1 } },
  });
  assert.deepEqual(extraDark.doc.values, {});
  assert.deepEqual(extraDark.invalid, [TEXT]);
});

test('T3: a malformed document or a missing row never throws', () => {
  assert.deepEqual(sanitizeStoredDoc(undefined), { doc: { schemaVersion: 1, values: {} }, orphans: [], invalid: [] });
  assert.deepEqual(sanitizeStoredDoc(null).invalid, []);
  assert.deepEqual(sanitizeStoredDoc('not a doc').invalid, ['(document)']);
  assert.deepEqual(sanitizeStoredDoc({ schemaVersion: 2, values: {} }).invalid, ['(document)']);
});

test('T4: duplicate, unknown, extra-key and out-of-range save bodies are rejected', () => {
  const token = (name: string, light: string) => ({ name, light });
  assert.deepEqual(
    parse({ expectedRevision: 0, tokens: [token(TEXT, '#000000'), token(TEXT, '#111111')] }),
    { ok: false, code: 'duplicate_name' },
  );
  assert.deepEqual(parse({ expectedRevision: 0, tokens: [token('constructor', '#000000')] }), {
    ok: false,
    code: 'invalid',
  });
  assert.deepEqual(
    parse({ expectedRevision: 0, tokens: [token(TEXT, '#000000')], scope: 'shared' }),
    { ok: false, code: 'invalid' },
  );
  assert.deepEqual(parse({ expectedRevision: -1, tokens: [] }), { ok: false, code: 'invalid' });
  assert.deepEqual(parse({ expectedRevision: 2 ** 31, tokens: [] }), { ok: false, code: 'invalid' });
  const oversized = Array.from({ length: Object.keys(TOKEN_SCHEMA).length + 1 }, () => token(TEXT, '#000000'));
  assert.deepEqual(parse({ expectedRevision: 0, tokens: oversized }), { ok: false, code: 'invalid' });
  assert.deepEqual(
    parse({ expectedRevision: 3, tokens: [token(TEXT, '#000000'), token(SURFACE, '#ffffff')] }),
    {
      ok: true,
      expectedRevision: 3,
      doc: { schemaVersion: 1, values: { [TEXT]: { light: '#000000' }, [SURFACE]: { light: '#ffffff' } } },
    },
  );
});

test('T4: a save value is checked against its own name, per mode', () => {
  assert.deepEqual(
    parse({ expectedRevision: 0, tokens: [{ name: TEXT, light: { value: 4, unit: 'px' } }] }),
    { ok: false, code: 'invalid' },
  );
  assert.deepEqual(
    parse({ expectedRevision: 0, tokens: [{ name: SPACE, light: { value: 4, unit: 'px' }, dark: '#000000' }] }),
    { ok: false, code: 'invalid' },
  );
});

test('T4: a save item rejects an extra key, and a value outside the schema bounds', () => {
  assert.deepEqual(
    parse({ expectedRevision: 0, tokens: [{ name: TEXT, light: '#000000', extra: 1 }] }),
    { ok: false, code: 'invalid' },
  );
  assert.deepEqual(
    parse({ expectedRevision: 0, tokens: [{ name: SPACE, light: { value: 200, unit: 'px' } }] }),
    { ok: false, code: 'invalid' },
  );
  // The bound itself is accepted (builder-space-1 max is 96).
  assert.deepEqual(
    parse({ expectedRevision: 0, tokens: [{ name: SPACE, light: { value: 96, unit: 'px' } }] }),
    { ok: true, expectedRevision: 0, doc: { schemaVersion: 1, values: { [SPACE]: { light: { value: 96, unit: 'px' } } } } },
  );
});

test('T5: dark resolves project.dark, project.light, shared.dark, shared.light, package.dark', () => {
  const dark = (shared: unknown, project: unknown) => resolveStoredTokens(shared, project).resolved[TEXT]?.dark;

  assert.equal(
    dark(
      { schemaVersion: 1, values: { [TEXT]: { light: '#111111', dark: '#222222' } } },
      { schemaVersion: 1, values: { [TEXT]: { light: '#333333', dark: '#444444' } } },
    ),
    '#444444',
  );
  // A light-only project override wins over shared dark.
  assert.equal(
    dark(
      { schemaVersion: 1, values: { [TEXT]: { light: '#111111', dark: '#222222' } } },
      { schemaVersion: 1, values: { [TEXT]: { light: '#333333' } } },
    ),
    '#333333',
  );
  assert.equal(
    dark(
      { schemaVersion: 1, values: { [TEXT]: { light: '#111111', dark: '#222222' } } },
      undefined,
    ),
    '#222222',
  );
  assert.equal(
    dark(
      { schemaVersion: 1, values: { [TEXT]: { light: '#111111' } } },
      { schemaVersion: 1, values: { [TEXT]: { light: '#333333' } } },
    ),
    '#333333',
  );
  assert.equal(dark({ schemaVersion: 1, values: { [TEXT]: { light: '#111111' } } }, undefined), '#111111');
  assert.equal(dark(undefined, undefined), readPackageTokenDefaults()[TEXT]?.dark);
});

test('T6: an override can break a pair that passes in shared, in dark mode only', () => {
  const shared = {
    schemaVersion: 1,
    values: {
      [TEXT]: { light: '#000000', dark: '#ffffff' },
      [SURFACE]: { light: '#ffffff', dark: '#000000' },
    },
  };
  const project = {
    schemaVersion: 1,
    values: { [TEXT]: { light: '#000000', dark: '#333333' } },
  };
  const isTextPair = (issue: { pair: { fg: string; bg: string } }) =>
    issue.pair.fg === TEXT && issue.pair.bg === SURFACE;

  const before = contrastByMode(resolveStoredTokens(shared, undefined).resolved);
  const after = contrastByMode(resolveStoredTokens(shared, project).resolved);
  assert.equal(before.dark.some(isTextPair), false);
  assert.equal(after.light.some(isTextPair), false);
  assert.equal(after.dark.some(isTextPair), true);
});
