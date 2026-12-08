import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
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

import {
  entryImportsForbidden,
  scanFilesForForbiddenImports,
} from '../scripts/blocks-server-dist-scan.mjs';

const require = createRequire(import.meta.url);
const distRoot = fileURLToPath(new URL('../dist/', import.meta.url));

const browserEntries = ['contracts', 'engine', 'tree', 'react', 'release', 'blocks'];

test('P5-R6 ./blocks/server resolves ESM and CJS and dist stays free of react', () => {
  assert.match(import.meta.resolve('@parker2808/cms-core/blocks/server'), /\/dist\/blocks\/server\.js$/);
  assert.match(require.resolve('@parker2808/cms-core/blocks/server'), /\/dist\/blocks\/server\.cjs$/);
  const code = readFileSync(join(distRoot, 'blocks/server.js'), 'utf8');
  assert.doesNotMatch(code, /\breact\b|react-dom/);
});

test('P5-R6 browser entries built dist never import remark, rehype, or unified', () => {
  for (const entry of browserEntries) {
    const hits = entryImportsForbidden(distRoot, entry);
    assert.deepEqual(hits, [], entry);
  }
});

test('mutation: browser dist scan fails when built blocks copy adds server imports', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'cms-core-blocks-scan-'));
  const copyPath = join(scratch, 'blocks-poison.js');
  try {
    copyFileSync(join(distRoot, 'blocks.js'), copyPath);
    const appendVariants = [
      '\nimport("unified");\n',
      "\nimport('remark-parse');\n",
      '\nrequire("remark-parse");\n',
      '\nimport x from "rehype-sanitize";\n',
    ];
    assert.deepEqual(entryImportsForbidden(distRoot, 'blocks'), []);
    for (const snippet of appendVariants) {
      writeFileSync(copyPath, readFileSync(join(distRoot, 'blocks.js'), 'utf8') + snippet);
      const hits = scanFilesForForbiddenImports([copyPath]);
      assert.ok(hits.length > 0, snippet);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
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

test('normalizeProseHref keeps percent-encoding in returned href', () => {
  const relative = '/a%20b?q=a%26b%23c';
  assert.equal(normalizeProseHref(relative), relative);
  const absolute = 'https://example.test/p%20q?x=a%26b%23c';
  assert.equal(normalizeProseHref(absolute), absolute);
  assert.equal(normalizeProseHref('/%2F%2Fevil.test'), null);
  assert.equal(normalizeProseHref('/safe%5Csegment'), null);
  assert.equal(normalizeProseHref('https://example.test/%2F%2Ftail'), null);
  assert.equal(normalizeProseHref('https%3A%2F%2Fevil.test/'), null);
});

test('normalizeProseHref rejects http, mailto, hash-only, and bare relative paths', () => {
  assert.equal(normalizeProseHref('http://example.test/a'), null);
  assert.equal(normalizeProseHref('mailto:user@example.test'), null);
  assert.equal(normalizeProseHref('#fragment'), null);
  assert.equal(normalizeProseHref('relative/path'), null);
  const html = renderProseMarkdown(
    'Visit http://evil.test or mailto:evil@x.test or <https://allowed.example/>\n\n[hash](#only)',
  );
  assert.doesNotMatch(html, /href="http:/i);
  assert.doesNotMatch(html, /href="mailto:/i);
  assert.doesNotMatch(html, /href="#only"/);
  assert.match(html, /href="https:\/\/allowed\.example\/"/);
});

test('normalizeProseHref strips literal bidi on relative paths and rejects encoded bidi on https', () => {
  assert.equal(normalizeProseHref(`/\u202eevil`), '/evil');
  assert.equal(normalizeProseHref('https://example.test/%E2%80%AE/x'), null);
});

test('P5-R7 relative and https paths reject non-ASCII path segments consistently', () => {
  assert.equal(normalizeProseHref('/liên-hệ'), null);
  assert.equal(normalizeProseHref('/li%C3%AAn'), null);
  assert.equal(normalizeProseHref('/path%20ok'), '/path%20ok');
  assert.equal(normalizeProseHref('https://example.test/liên'), null);
  assert.equal(normalizeProseHref('https://example.test/path%20ok'), 'https://example.test/path%20ok');
});

test('sanitize schema keeps default script strip list', () => {
  const source = readFileSync(
    join(fileURLToPath(new URL('../src/', import.meta.url)), 'blocks/server/sanitize-schema.ts'),
    'utf8',
  );
  assert.doesNotMatch(source, /strip:\s*\[\s*\]/);
  assert.match(source, /defaultSchema\.strip/);
});

test('prose markdown unwraps h1 and h5 or deeper headings to plain text', () => {
  const html = renderProseMarkdown('# Title one\n\n## Allowed\n\n##### Deep\n\n###### Deeper');
  assert.doesNotMatch(html, /<h1\b/i);
  assert.doesNotMatch(html, /<h5\b/i);
  assert.doesNotMatch(html, /<h6\b/i);
  assert.match(html, /<h2>Allowed<\/h2>/);
  assert.match(html, /Title one/);
  assert.match(html, /Deep/);
});

test('P5 limits: list-blockquote chains beyond depth fail closed', () => {
  const deep = `${'- > '.repeat(PROSE_MARKDOWN_MAX_DEPTH / 2 + 2)}text\n`;
  assert.throws(() => renderProseMarkdown(deep), (error) => {
    return error instanceof ProseRenderError && error.code === 'PROSE_MARKDOWN_TOO_DEEP';
  });
});

test('P5 limits: long hyphen list marker run fails closed before remark', () => {
  const run = `${'- '.repeat(1001)}text\n`;
  assert.throws(() => renderProseMarkdown(run), (error) => {
    return error instanceof ProseRenderError && error.code === 'PROSE_MARKDOWN_TOO_DEEP';
  });
});

test('S1e fix: single long list item text does not trip marker-run depth guard', () => {
  const body = 'a'.repeat(4000);
  for (const prefix of ['- ', '* ', '+ ', '1. ']) {
    const md = `${prefix}${body}\n`;
    const html = renderProseMarkdown(md);
    assert.ok(html.includes(body.slice(0, 200)), prefix);
  }
  assert.doesNotThrow(() => renderProseMarkdown(`- ${'a'.repeat(1990)}\n`));
  assert.doesNotThrow(() => renderProseMarkdown(`- ${'a'.repeat(2000)}\n`));
});

test('S1e fix: marker-only depth probes reject long runs but not item text alone', () => {
  assert.doesNotThrow(() => renderProseMarkdown(`- ${'a'.repeat(1990)}\n`));
  assert.throws(() => renderProseMarkdown(`${'- '.repeat(1001)}x\n`), (error) => {
    return error instanceof ProseRenderError && error.code === 'PROSE_MARKDOWN_TOO_DEEP';
  });
  assert.doesNotThrow(() => renderProseMarkdown(`1. ${'a'.repeat(2000)}\n`));
});

test('P5 limits: deep asterisk, plus, and ordered list marker runs fail closed', () => {
  const deep = PROSE_MARKDOWN_MAX_DEPTH + 2;
  for (const prefix of ['* ', '+ ', '1. ']) {
    const run = `${prefix.repeat(deep)}text\n`;
    assert.throws(() => renderProseMarkdown(run), (error) => {
      return error instanceof ProseRenderError && error.code === 'PROSE_MARKDOWN_TOO_DEEP';
    }, prefix);
  }
});

test('P5 limits: list-blockquote chains with asterisk markers fail closed', () => {
  const deep = `${'* > '.repeat(PROSE_MARKDOWN_MAX_DEPTH / 2 + 2)}text\n`;
  assert.throws(() => renderProseMarkdown(deep), (error) => {
    return error instanceof ProseRenderError && error.code === 'PROSE_MARKDOWN_TOO_DEEP';
  });
});

test('S1e fix: ordered list-blockquote marker chains count toward depth guard', () => {
  const deepOrdered = `${'1. > '.repeat(PROSE_MARKDOWN_MAX_DEPTH / 2 + 2)}text\n`;
  assert.throws(() => renderProseMarkdown(deepOrdered), (error) => {
    return error instanceof ProseRenderError && error.code === 'PROSE_MARKDOWN_TOO_DEEP';
  });
  const reversed = `${'> 1. '.repeat(PROSE_MARKDOWN_MAX_DEPTH / 2 + 2)}text\n`;
  assert.throws(() => renderProseMarkdown(reversed), (error) => {
    return error instanceof ProseRenderError && error.code === 'PROSE_MARKDOWN_TOO_DEEP';
  });
});

test('P5 limits: mixed hyphen and asterisk marker run fails closed', () => {
  const mixed = `${'- * '.repeat(40)}text\n`;
  assert.throws(() => renderProseMarkdown(mixed), (error) => {
    return error instanceof ProseRenderError && error.code === 'PROSE_MARKDOWN_TOO_DEEP';
  });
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
  assert.doesNotMatch(html, /<a\s/i);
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