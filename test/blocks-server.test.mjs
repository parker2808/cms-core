import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';

import {
  normalizeProseHref,
  PROSE_MARKDOWN_MAX_DEPTH,
  PROSE_MARKDOWN_MAX_LENGTH,
  ProseRenderError,
  renderProseMarkdown,
} from '@parker2808/cms-core/blocks/server';

const require = createRequire(import.meta.url);
const distRoot = fileURLToPath(new URL('../dist/', import.meta.url));

const browserEntries = ['contracts', 'engine', 'tree', 'react', 'release', 'blocks'];
const serverDependencyRoots = [
  'unified',
  'remark-parse',
  'remark-rehype',
  'rehype-sanitize',
  'rehype-stringify',
  'unist-util-visit',
];

function distFilesForEntry(entry) {
  if (entry.includes('/')) {
    const [head, tail] = entry.split('/');
    return [join(distRoot, head, `${tail}.js`), join(distRoot, head, `${tail}.cjs`)];
  }
  return [join(distRoot, `${entry}.js`), join(distRoot, `${entry}.cjs`)];
}

function collectImportSpecifiers(code) {
  const specifiers = new Set();
  for (const match of code.matchAll(/from\s*["']([^"']+)["']/g)) specifiers.add(match[1]);
  for (const match of code.matchAll(/import\s*["']([^"']+)["']/g)) specifiers.add(match[1]);
  for (const match of code.matchAll(/require\s*\(\s*["']([^"']+)["']\s*\)/g)) specifiers.add(match[1]);
  return specifiers;
}

function entryImportsForbidden(entry) {
  const hits = [];
  for (const file of distFilesForEntry(entry)) {
    const code = readFileSync(file, 'utf8');
    for (const specifier of collectImportSpecifiers(code)) {
      const root = specifier.split('/')[0];
      if (serverDependencyRoots.includes(root) || serverDependencyRoots.includes(specifier)) {
        hits.push({ file, specifier });
      }
    }
  }
  return hits;
}

test('P5-R6 ./blocks/server resolves ESM and CJS and dist stays free of react', () => {
  assert.match(import.meta.resolve('@parker2808/cms-core/blocks/server'), /\/dist\/blocks\/server\.js$/);
  assert.match(require.resolve('@parker2808/cms-core/blocks/server'), /\/dist\/blocks\/server\.cjs$/);
  const code = readFileSync(join(distRoot, 'blocks/server.js'), 'utf8');
  assert.doesNotMatch(code, /\breact\b|react-dom/);
});

test('P5-R6 browser entries built dist never import remark, rehype, or unified', () => {
  for (const entry of browserEntries) {
    const hits = entryImportsForbidden(entry);
    assert.deepEqual(hits, [], entry);
  }
});

test('mutation: browser dist scan fails when blocks entry imports unified', () => {
  const original = readFileSync(join(distRoot, 'blocks.js'), 'utf8');
  const poisoned = `${original}\nimport "unified";\n`;
  const hits = [];
  for (const specifier of collectImportSpecifiers(poisoned)) {
    const root = specifier.split('/')[0];
    if (serverDependencyRoots.includes(root) || serverDependencyRoots.includes(specifier)) {
      hits.push(specifier);
    }
  }
  assert.ok(hits.length > 0);
  assert.deepEqual(entryImportsForbidden('blocks'), []);
});

test('P5-R5 renders allowed markdown to sanitized HTML', () => {
  const html = renderProseMarkdown('## Title\n\nHello **world** and [ok](/path).');
  assert.match(html, /<h2>Title<\/h2>/);
  assert.match(html, /<strong>world<\/strong>/);
  assert.match(html, /<a href="\/path">ok<\/a>/);
  assert.doesNotMatch(html, /<script|onerror|javascript:/i);
});

test('P5-T1 raw HTML and script tags never appear in output', () => {
  const html = renderProseMarkdown('<script>alert(1)</script>\n\n[x](javascript:alert(2))');
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /alert\s*\(/);
  assert.doesNotMatch(html, /javascript:/i);
});

test('P5-T2 javascript: href obfuscation is stripped', () => {
  const payloads = [
    '[x](javascript:alert(1))',
    '[x](JaVaScRiPt:alert(1))',
    '[x](java\tscript:alert(1))',
    '[x](javascript&#58;alert(1))',
    '[x](javascript%3Aalert(1))',
    '[ref]: javascript:alert(1)\n\n[x][ref]',
  ];
  for (const markdown of payloads) {
    const html = renderProseMarkdown(markdown);
    assert.doesNotMatch(html, /<a\s/i, markdown);
    assert.doesNotMatch(html, /javascript:/i, markdown);
  }
});

test('P5-T2 data: and vbscript: links are stripped', () => {
  for (const scheme of ['data:text/html,<svg/onload=alert(1)>', 'vbscript:msgbox(1)']) {
    const html = renderProseMarkdown(`[x](${scheme})`);
    assert.doesNotMatch(html, /<a\s/i);
    assert.doesNotMatch(html, new RegExp(scheme.split(':')[0], 'i'));
  }
});

test('P5-R7 protocol relative and backslash paths are rejected', () => {
  assert.equal(normalizeProseHref('//evil.test/x'), null);
  assert.equal(normalizeProseHref('/\\evil'), null);
  assert.equal(normalizeProseHref('//host'), null);
  for (const href of ['//evil.test', '/\\host', 'https://ok.test/path']) {
    const html = renderProseMarkdown(`[x](${href})`);
    if (href.startsWith('https://')) {
      assert.match(html, /rel="noopener noreferrer"/);
      assert.match(html, /href="https:\/\/ok\.test\/path"/);
    } else {
      assert.doesNotMatch(html, /<a\s/i);
    }
  }
});

test('P5-T2 external https links get rel noopener noreferrer', () => {
  const html = renderProseMarkdown('[x](https://example.com/a)');
  assert.match(html, /href="https:\/\/example\.com\/a"/);
  assert.match(html, /rel="noopener noreferrer"/);
});

test('P5-T1 event handler attributes never survive', () => {
  const html = renderProseMarkdown('<p onclick="alert(1)">x</p>');
  assert.doesNotMatch(html, /onclick/i);
  assert.doesNotMatch(html, /onerror/i);
});

test('P5-R8 images drop without allowlist and honor host allowlist', () => {
  const stripped = renderProseMarkdown('![a](https://evil.test/x.png)');
  assert.doesNotMatch(stripped, /<img/i);
  const kept = renderProseMarkdown('![a](https://cdn.example/x.png)', {
    imageAllowedHosts: ['cdn.example'],
  });
  assert.match(kept, /<img[^>]+src="https:\/\/cdn\.example\/x\.png"/);
  const blocked = renderProseMarkdown('![a](https://evil.test/x.png)', {
    imageAllowedHosts: ['cdn.example'],
  });
  assert.doesNotMatch(blocked, /<img/i);
});

test('P5-T1 unicode and entity obfuscation in URLs', () => {
  const rtl = '[x](https://example.com/%E2%80%AE/evil)';
  const html = renderProseMarkdown(rtl);
  assert.match(html, /href="https:\/\/example\.com/);
  assert.doesNotMatch(html, /javascript:/i);
});

test('P5 limits: oversize markdown fails closed', () => {
  assert.throws(
    () => renderProseMarkdown('a'.repeat(PROSE_MARKDOWN_MAX_LENGTH + 1)),
  );
  try {
    renderProseMarkdown('a'.repeat(PROSE_MARKDOWN_MAX_LENGTH + 1));
  } catch (error) {
    assert.ok(error instanceof ProseRenderError);
    assert.equal(error.code, 'PROSE_MARKDOWN_TOO_LONG');
  }
});

test('P5 limits: deep blockquote nesting fails closed', () => {
  const deep = `${'>'.repeat(PROSE_MARKDOWN_MAX_DEPTH + 1)} nested\n`;
  assert.throws(() => renderProseMarkdown(deep), (error) => {
    return error instanceof ProseRenderError && error.code === 'PROSE_MARKDOWN_TOO_DEEP';
  });
});

test('P5-T1 null byte in markdown does not yield partial script output', () => {
  const html = renderProseMarkdown('hello\u0000<script>alert(1)</script>');
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /hello/);
});

test('./blocks/server sources do not import react', () => {
  const reactImport = /(?:import|export)\s[^'"]*['"]react(?:\/|['"])/;
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  assert.doesNotMatch(readFileSync(join(root, 'blocks-server.ts'), 'utf8'), reactImport);
  const pending = [join(root, 'blocks/server')];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else if (/\.ts$/.test(entry.name)) {
        assert.doesNotMatch(readFileSync(file, 'utf8'), reactImport, file);
      }
    }
  }
});