import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { genericBlockPropSchemas } from '@parker2808/cms-core/blocks';
import { schemaToFields } from '@parker2808/cms-core/react';
import {
  assertStudioFieldLabelKeysMatch,
  assertStudioFieldLabelKeysMatchComponents,
  assertStudioFieldLabelsComplete,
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
  assert.doesNotThrow(() => assertStudioFieldLabelKeysMatchComponents());
  for (const type of STUDIO_COMPONENTS) {
    const paths = collectFieldPaths(type);
    const labels = STUDIO_FIELD_LABELS[type];
    assertStudioFieldLabelsComplete(labels, type, paths);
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
  const paths = collectFieldPaths('button');
  assertStudioFieldLabelsComplete(STUDIO_FIELD_LABELS.button, 'button', paths);
  const broken = { ...STUDIO_FIELD_LABELS.button };
  delete broken.label;
  assert.throws(
    () => assertStudioFieldLabelsComplete(broken, 'button', paths),
    /missing button\.label/,
  );
});

test('mutation: component and label key sets stay aligned both ways', () => {
  const labelKeys = Object.keys(STUDIO_FIELD_LABELS).sort();
  const componentKeys = [...STUDIO_COMPONENTS].sort();
  assert.deepEqual(labelKeys, componentKeys);
  assert.throws(
    () =>
      assertStudioFieldLabelKeysMatch(STUDIO_COMPONENTS, {
        ...STUDIO_FIELD_LABELS,
        orphan: { x: { en: 'X', vi: 'X' } },
      }),
    /labels without component orphan/,
  );
  const missingButton = { ...STUDIO_FIELD_LABELS };
  delete missingButton.button;
  assert.throws(
    () => assertStudioFieldLabelKeysMatch(STUDIO_COMPONENTS, missingButton),
    /component without labels button/,
  );
});

test('P5-R3 getStudioLabel falls back to en and returns field path when missing', () => {
  assert.equal(getStudioLabel('button', 'label', 'en'), 'Label');
  assert.equal(getStudioLabel('button', 'label', 'vi'), 'Nhãn');
  assert.equal(getStudioLabel('button', 'label', 'VI'), 'Nhãn');
  assert.equal(getStudioLabel('button', 'label', 'vi-VN'), 'Nhãn');
  assert.equal(getStudioLabel('button', 'label', 'en-US'), 'Label');
  assert.equal(getStudioLabel('button', 'label', 'fr'), 'Label');
  assert.equal(getStudioLabel('button', 'missing', 'en'), 'missing');
  assert.equal(getStudioLabel('not-a-component', 'missing', 'en'), 'missing');
  assert.equal(getStudioLabel('button', '__proto__', 'en'), '__proto__');
  assert.equal(getStudioLabel('button', 'constructor', 'en'), 'constructor');
  assert.equal(getStudioLabel('button', 'toString', 'en'), 'toString');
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

test('P5-R3 page-header and cta-band share VI label for Intro', () => {
  assert.equal(STUDIO_FIELD_LABELS['page-header'].intro.vi, 'Giới thiệu');
  assert.equal(STUDIO_FIELD_LABELS['cta-band'].intro.vi, 'Giới thiệu');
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
