import assert from 'node:assert/strict';
import { test } from 'node:test';

import { testNames } from '../scripts/proof-matrix-test-names.mjs';

const src = (...lines) => lines.join('\n');
const IMPORT = "import { test } from 'node:test';";
const parse = (text, file = 'fixture.test.ts') => testNames(file, text);
const counted = (text, file) => {
  const r = parse(text, file);
  assert.equal(r.error, null, r.error ?? '');
  return r;
};
const refused = (text, file) => assert.notEqual(parse(text, file).error, null);

// Green: counted shapes
test('top-level literal and cooked string are counted', () => {
  assert.deepEqual(counted(src(IMPORT, "test('a', () => {});")).literals, ['a']);
});

test('await test() at top level is counted', () => {
  assert.deepEqual(counted(src(IMPORT, "await test('aw', async () => {});")).literals, ['aw']);
});

test('template with substitutions in nested for...of is counted as raw text', () => {
  const r = counted(src(IMPORT, "for (const m of ['a', 'b']) {", '  const x = 1;', '  test(`case ${m}`, () => {});', '}'));
  assert.deepEqual(r.templates, ['case ${m}']);
});

test('nested for...of without braces between loops is counted (csrf-route-entry shape)', () => {
  const r = counted(src(IMPORT, "for (const a of ['GET']) for (const b of [1, 2]) {", '  const row = `m ${a} ${b}`;', '  test(row, () => {});', '}'));
  assert.deepEqual(r.templates, ['m ${a} ${b}']);
});

test('const row template then test(row, fn) is counted', () => {
  const r = counted(src(IMPORT, 'const row = `csrf ${m} 401`;', 'test(row, () => {});'));
  assert.deepEqual(r.templates, ['csrf ${m} 401']);
});

test('{ timeout } options are allowed, plain and shorthand', () => {
  assert.deepEqual(counted(src(IMPORT, "test('t', { timeout: 5 }, () => {});")).literals, ['t']);
  assert.deepEqual(counted(src(IMPORT, 'const timeout = 5;', "test('s', { timeout }, () => {});")).literals, ['s']);
});

test('an .mjs file is accepted', () => {
  assert.deepEqual(counted(src(IMPORT, "test('m', () => {});"), 'x.test.mjs').literals, ['m']);
});

// Red: file, import and parse rules
test('a parse error fails with the file name', () => {
  const r = parse(src(IMPORT, "test('a', () => {"));
  assert.match(r.error, /^fixture\.test\.ts: /);
});

test('a wrong extension fails', () => refused(src(IMPORT, "test('a', () => {});"), 'x.test.js'));

test('test not imported from node:test fails', () => {
  refused(src("import { test } from 'other';", "test('a', () => {});"));
});

test('aliased or type-only node:test imports fail', () => {
  refused(src("import { test as t } from 'node:test';", "t('a', () => {});"));
  refused(src("import type { test } from 'node:test';", "test('a', () => {});"));
});

test('shadowed test (parameter) fails', () => {
  refused(src(IMPORT, "function f(test) { test('a', () => {}); }"));
});

test('enum, namespace, import-equals and a binding named test fail', () => {
  refused(src(IMPORT, 'enum test { A }'));
  refused(src(IMPORT, 'namespace test { export const x = 1; }'));
  refused(src(IMPORT, "import test = require('x');"));
  refused(src(IMPORT, "const { test } = { test: () => {} };"));
});

// Red (not counted): callee and position
test('t.test and test.skip are not counted', () => {
  assert.deepEqual(counted(src(IMPORT, "t.test('a', () => {});")).literals, []);
  assert.deepEqual(counted(src(IMPORT, "test.skip('b', () => {});")).literals, []);
});

test('{ skip: true } options are not counted', () => {
  assert.deepEqual(counted(src(IMPORT, "test('c', { skip: true }, () => {});")).literals, []);
});

test('a call inside if (false) is not counted', () => {
  assert.deepEqual(counted(src(IMPORT, "if (false) { test('a', () => {}); }")).literals, []);
});

test('a call inside an uncalled function is not counted', () => {
  assert.deepEqual(counted(src(IMPORT, "function f() { test('a', () => {}); }")).literals, []);
});

test('a call inside a callback is not counted; the outer call is', () => {
  const r = counted(src(IMPORT, "test('outer', () => { test('inner', () => {}); });"));
  assert.deepEqual(r.literals, ['outer']);
});

// Red: loops (Revision 1 rules 2 and 4)
test('continue, break and if-continue in a loop body stop the test from counting', () => {
  const loop = (...body) => src(IMPORT, "for (const m of ['a']) {", ...body, '}');
  assert.deepEqual(counted(loop('  continue;', "  test('a', () => {});")).literals, []);
  assert.deepEqual(counted(loop('  if (m) continue;', "  test('b', () => {});")).literals, []);
  assert.deepEqual(counted(loop("  test('c', () => {});", '  break;')).literals, []);
});

test('a loop over a literal empty array is not counted', () => {
  assert.deepEqual(counted(src(IMPORT, "for (const m of []) { test('a', () => {}); }")).literals, []);
});

test('for await is not counted', () => {
  assert.deepEqual(counted(src(IMPORT, "for await (const m of [1]) { test('a', () => {}); }")).literals, []);
});

// Red: name resolution (rule 5)
test('an identifier bound in an outer scope is not counted', () => {
  const r = counted(src(IMPORT, 'const row = `case ${m}`;', "for (const m of ['a']) { test(row, () => {}); }"));
  assert.deepEqual(r.templates, []);
});

test('an identifier bound by let is not counted', () => {
  const r = counted(src(IMPORT, 'let row = `case ${m}`;', 'test(row, () => {});'));
  assert.deepEqual(r.templates, []);
});

test('an identifier bound by concatenation is not counted', () => {
  const r = counted(src(IMPORT, "const row = 'a' + m;", 'test(row, () => {});'));
  assert.deepEqual(r.literals, []);
});

test('duplicate literals and duplicate templates are both reported', () => {
  const lit = counted(src(IMPORT, "test('a', () => {});", "test('a', () => {});"));
  assert.deepEqual(lit.literals, ['a', 'a']);
  const tpl = counted(src(IMPORT, 'for (const m of [1]) { test(`k ${m}`, () => {}); }', 'for (const m of [2]) { test(`k ${m}`, () => {}); }'));
  assert.deepEqual(tpl.templates, ['k ${m}', 'k ${m}']);
});

// Red: callback and options (Revision 1 rule 3)
test('red: an unconditional .skip( or .todo( on the first parameter is not counted', () => {
  assert.deepEqual(counted(src(IMPORT, "test('a', (t) => { t.skip('x'); });")).literals, []);
  assert.deepEqual(counted(src(IMPORT, "test('b', (t) => { t.todo(); });")).literals, []);
  assert.deepEqual(counted(src(IMPORT, "test('c', (t) => t.skip('x'));")).literals, []);
  assert.deepEqual(counted(src(IMPORT, "test('d', (t) => { { t.skip('x'); } });")).literals, []);
  assert.deepEqual(counted(src(IMPORT, "test('e', (t) => { return t.skip('x'); });")).literals, []);
});

test('red: an unconditional skip in a try or finally block is not counted; in catch it is', () => {
  assert.deepEqual(counted(src(IMPORT, "test('f', (t) => { try { work(); } finally { t.skip('x'); } });")).literals, []);
  assert.deepEqual(counted(src(IMPORT, "test('g', (t) => { try { t.skip('x'); } catch {} });")).literals, []);
  assert.deepEqual(counted(src(IMPORT, "test('h', (t) => { try { work(); } catch { t.skip('x'); } });")).literals, ['h']);
});

test('green: a conditional skip (if, ternary, logical) keeps the test counted', () => {
  assert.deepEqual(counted(src(IMPORT, "test('i', (t) => { if (!url) t.skip('x'); });")).literals, ['i']);
  assert.deepEqual(counted(src(IMPORT, "test('j', (t) => { if (!url) { t.skip('x'); } });")).literals, ['j']);
  assert.deepEqual(counted(src(IMPORT, "test('k', (t) => { url ? t.skip('x') : null; });")).literals, ['k']);
  assert.deepEqual(counted(src(IMPORT, "test('l', (t) => { url && t.todo(); });")).literals, ['l']);
});

// Past HOLD reproducers: 08e93c4, bfdf3e7, a6477c2
test('08e93c4: a test line after a block comment opener is not counted', () => {
  assert.deepEqual(counted(src(IMPORT, 'const a = 1; /*', "test('a', () => {});", '*/')).literals, []);
});

test('08e93c4: a test line inside a multi-line template literal is not counted', () => {
  assert.deepEqual(counted(src(IMPORT, 'const s = `', "test('a', () => {});", '`;')).literals, []);
});

test('08e93c4: a test line inside a quoted string is not counted', () => {
  assert.deepEqual(counted(src(IMPORT, "const s = \"test('a', () => {})\";")).literals, []);
});

test('bfdf3e7: literal and template inside a block comment are not counted', () => {
  const r = counted(src(IMPORT, '/* test(\'a\', () => {}); test(`b ${m}`, () => {}); */'));
  assert.deepEqual(r.literals, []);
  assert.deepEqual(r.templates, []);
});

test('a6477c2: name only in a line comment, a regex .test( call, and template forms are not counted', () => {
  assert.deepEqual(counted(src(IMPORT, "// test('x', () => {});")).literals, []);
  assert.deepEqual(counted(src(IMPORT, "const re = /x/; /x/.test('name');")).literals, []);
  assert.deepEqual(counted(src(IMPORT, '// test(`x ${m}`, () => {});')).templates, []);
});
