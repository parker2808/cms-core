import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const packageDirectory = dirname(dirname(fileURLToPath(import.meta.url)));
const cssPath = join(packageDirectory, 'dist', 'react', 'styles.css');

function collectCustomProperties(css) {
  const declared = new Set();
  for (const match of css.matchAll(/--([a-zA-Z0-9_-]+)\s*:/g)) {
    declared.add(`--${match[1]}`);
  }
  return declared;
}

function collectVarUses(css) {
  const used = new Set();
  for (const match of css.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
    used.add(match[1]);
  }
  return used;
}

test('packed styles.css is plain CSS with cms-builder- prefixes and declared custom properties', () => {
  const css = readFileSync(cssPath, 'utf8');
  assert.ok(css.length > 0);
  assert.doesNotMatch(css, /@import\b/);
  assert.doesNotMatch(css, /url\s*\(\s*['"]?https?:\/\//);

  const classNames = [];
  for (const block of css.split('}')) {
    const selectorPart = block.split('{')[0] ?? '';
    for (const match of selectorPart.matchAll(/\.([a-zA-Z_][\w-]*)/g)) {
      classNames.push(match[1]);
    }
  }
  assert.ok(classNames.length > 0);
  for (const className of classNames) {
    assert.ok(
      className.startsWith('cms-builder-'),
      `class .${className} must use cms-builder- prefix`,
    );
  }

  const declared = collectCustomProperties(css);
  const used = collectVarUses(css);
  for (const variable of used) {
    assert.ok(
      declared.has(variable),
      `var(${variable}) must have a default in the same file`,
    );
  }
});