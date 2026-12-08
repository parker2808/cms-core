import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { genericBlockPropSchemas } from '@parker2808/cms-core/blocks';
import { schemaToFields } from '@parker2808/cms-core/react';
import {
  getStudioLabel,
  STUDIO_COMPONENTS,
  STUDIO_FIELD_LABELS,
} from '@parker2808/cms-core/release';
import { starterComponentSchemas } from '@parker2808/cms-core/tree';

const STUDIO_GENERIC = new Set(['page-header', 'prose', 'cta-band']);

const LABEL_ALLOWED_IDENTICAL = new Set(['prose.markdown']);

const DASH_OR_MARKUP = /[\u2013\u2014<>{}$]|--/;

function propSchemaFor(type) {
  if (Object.hasOwn(starterComponentSchemas, type)) {
    return starterComponentSchemas[type];
  }
  if (STUDIO_GENERIC.has(type)) {
    return genericBlockPropSchemas[type];
  }
  throw new Error(`missing schema for ${type}`);
}

function collectFieldPaths(type) {
  return schemaToFields(propSchemaFor(type), {
    labelFor: (path) => getStudioLabel(type, path, 'vi'),
  }).map((field) => field.path);
}

test('P5-R3 every Studio item field has EN and VI labels', () => {
  for (const type of STUDIO_COMPONENTS) {
    const paths = collectFieldPaths(type);
    const labels = STUDIO_FIELD_LABELS[type];
    for (const path of paths) {
      assert.ok(Object.hasOwn(labels, path), `${type}.${path}`);
      const entry = labels[path];
      assert.equal(typeof entry.en, 'string');
      assert.equal(typeof entry.vi, 'string');
      assert.ok(entry.en.length > 0, `${type}.${path}.en`);
      assert.ok(entry.vi.length > 0, `${type}.${path}.vi`);
    }
    if (paths.length === 0) {
      assert.deepEqual(Object.keys(labels), []);
    } else {
      for (const key of Object.keys(labels)) {
        assert.ok(paths.includes(key), `extra label ${type}.${key}`);
      }
    }
  }
});

test('mutation: completeness guard fails when a label row is removed', () => {
  function assertLabelsComplete(labels, type) {
    for (const path of collectFieldPaths(type)) {
      if (!Object.hasOwn(labels, path)) {
        throw new Error(`missing ${type}.${path}`);
      }
    }
  }
  assertLabelsComplete(STUDIO_FIELD_LABELS.button, 'button');
  const broken = { ...STUDIO_FIELD_LABELS.button };
  delete broken.label;
  assert.throws(() => assertLabelsComplete(broken, 'button'), /missing button\.label/);
});

test('P5-R3 getStudioLabel falls back to en and returns field path when missing', () => {
  assert.equal(getStudioLabel('button', 'label', 'en'), 'Label');
  assert.equal(getStudioLabel('button', 'label', 'vi'), 'Nhãn');
  assert.equal(getStudioLabel('button', 'label', 'fr'), 'Label');
  assert.equal(getStudioLabel('button', 'missing', 'en'), 'missing');
});

test('P5-R3 label strings stay free of dashes, markup, and template placeholders', () => {
  for (const type of STUDIO_COMPONENTS) {
    for (const [path, entry] of Object.entries(STUDIO_FIELD_LABELS[type])) {
      for (const locale of ['en', 'vi']) {
        const text = entry[locale];
        assert.doesNotMatch(text, DASH_OR_MARKUP, `${type}.${path}.${locale}`);
        assert.doesNotMatch(text, /\{\{|\}\}|%\w+%/, `${type}.${path}.${locale}`);
      }
      const key = `${type}.${path}`;
      if (entry.en === entry.vi && !LABEL_ALLOWED_IDENTICAL.has(key)) {
        assert.fail(`identical en/vi without allowlist: ${key}`);
      }
    }
  }
});

test('schemaToFields can build Studio fields from package labels', () => {
  const fields = schemaToFields(starterComponentSchemas.button, {
    labelFor: (path) => getStudioLabel('button', path, 'vi'),
  });
  assert.equal(fields.find((field) => field.path === 'href')?.label, 'URL liên kết');
});

test('P5-R3 studio label map stays in the release bundle only', () => {
  const bundle = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../dist/release.js'),
    'utf8',
  );
  assert.match(bundle, /getStudioLabel/);
  assert.doesNotMatch(bundle, /\buse client\b/);
});