import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

import { checkRoutes } from '../scripts/check-routes.mjs';

const roots = [];
const DR = 'export function defineRoute(){return{GET:()=>{},POST:()=>{},PUT:()=>{},PATCH:()=>{},DELETE:()=>{}};}\n';
const I = "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); ";
const e = (f, m, x) => `${f}: ${m} ${x}`;
function w(root, rel, body) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
}
function studio(files) {
  const root = mkdtempSync(join(tmpdir(), 'chk-routes-'));
  roots.push(root);
  w(root, 'src/server/http/define-route.ts', DR);
  for (const [rel, body] of Object.entries(files)) w(root, rel, body);
  return checkRoutes({ studioRoot: root });
}

/** @type {[string, Record<string,string>, string|null, string[]?][]} */
const rows = [
  ['pass wrapped', { 'app/api/x/route.ts': `${I}export const GET=r.GET;` }, null],
  ['pass as alias', { 'app/a/route.ts': "import { defineRoute as dr } from '../../src/server/http/define-route.ts';\nconst r=dr({}); export const GET=r.GET;" }, null],
  ['pass rel no ext', { 'app/b/route.ts': "import { defineRoute } from '../../src/server/http/define-route';\nconst r=defineRoute({}); export const POST=r.POST;" }, null],
  ['pass inline', { 'app/c/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nexport const GET=defineRoute<1>({}).GET; export const runtime='nodejs';" }, null],
  ['pass types', { 'app/e/route.ts': `${I}type T=1; export type { T }; export interface I{x:number}; export const GET=r.GET;` }, null],
  ['export let GET', { 'app/p1a/route.ts': `${I}export let GET=r.GET;` }, e('app/p1a/route.ts', 'method export not const', 'GET'), [e('app/p1a/route.ts', 'method export not const', 'GET')]],
  ['export var GET', { 'app/p1b/route.ts': `${I}export var GET=r.GET;` }, e('app/p1b/route.ts', 'method export not const', 'GET'), [e('app/p1b/route.ts', 'method export not const', 'GET')]],
  ['GET reassigned', { 'app/p1c/route.ts': `${I}export const GET=r.GET; GET=async()=>new Response('x');` }, e('app/p1c/route.ts', 'route object used outside export bindings', 'GET')],
  ['export class', { 'app/p2a/route.ts': `${I}export class C{} export const GET=r.GET;` }, e('app/p2a/route.ts', 'disallowed export', 'C')],
  ['export default class', { 'app/p2b/route.ts': 'export default class{}' }, e('app/p2b/route.ts', 'export default not allowed', 'default'), [e('app/p2b/route.ts', 'export default not allowed', 'default')]],
  ['export import', { 'app/p2c/route.ts': "export import x = require('x'); export const GET=1;" }, e('app/p2c/route.ts', 'export import not allowed', 'x')],
  ['runtime as const', { 'app/p2d/route.ts': `${I}export const GET=r.GET; export const runtime='nodejs' as const;` }, e('app/p2d/route.ts', 'non-literal config export', 'runtime')],
  ['export star', { 'app/j/route.ts': "export * from './x';" }, e('app/j/route.ts', 'export star not allowed', '*'), [e('app/j/route.ts', 'export star not allowed', '*')]],
  ['export star as', { 'app/j2/route.ts': "export * as ns from './x';" }, e('app/j2/route.ts', 'export star not allowed', '*')],
  ['re-export mod', { 'app/k/route.ts': "export { GET } from './h';" }, e('app/k/route.ts', 're-export from module not allowed', '*')],
  ['import js spec', { 'app/ij/route.ts': "import { defineRoute } from '@/server/http/define-route.js';\nconst r=defineRoute({}); export const GET=r.GET;" }, e('app/ij/route.ts', 'defineRoute not imported from real module', 'r')],
  ['import mjs spec', { 'app/im/route.ts': "import { defineRoute } from '@/server/http/define-route.mjs';\nconst r=defineRoute({}); export const GET=r.GET;" }, e('app/im/route.ts', 'defineRoute not imported from real module', 'r')],
  ['shorthand r', { 'app/sh/route.ts': `${I}function foo(x){} foo({r}); export const GET=r.GET;` }, e('app/sh/route.ts', 'route object used outside export bindings', 'r')],
  ['pass r to fn', { 'app/fn/route.ts': `${I}function side(x){} side(r); export const GET=r.GET;` }, e('app/fn/route.ts', 'route object used outside export bindings', 'r')],
  ['export let foo', { 'app/lv/route.ts': `${I}export let foo=1; export const GET=r.GET;` }, e('app/lv/route.ts', 'disallowed export', 'foo')],
  ['export namespace', { 'app/ns/route.ts': `${I}export namespace N{} export const GET=r.GET;` }, e('app/ns/route.ts', 'export namespace not allowed', 'N')],
  ['export declare', { 'app/dc/route.ts': `${I}export declare const x:1; export const GET=r.GET;` }, e('app/dc/route.ts', 'export declare not allowed', 'declare')],
  ['call apply', { 'app/e3/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nexport const GET=defineRoute({}).GET.call(null);" }, e('app/e3/route.ts', 'unwrapped method export', 'GET')],
  ['raw function', { 'app/g/route.ts': 'export async function GET(){}' }, e('app/g/route.ts', 'unwrapped method export', 'GET')],
  ['export default', { 'app/i/route.ts': 'export default 1;' }, e('app/i/route.ts', 'export default not allowed', 'default')],
  ['destructure', { 'app/m/route.ts': `${I}export const { GET }=r;` }, e('app/m/route.ts', 'destructured export not allowed', '{ GET }')],
  ['wrong module', { 'app/o/route.ts': "import { defineRoute } from '@/server/http/fake-route.ts';\nconst r=defineRoute({}); export const GET=r.GET;" }, e('app/o/route.ts', 'defineRoute not imported from real module', 'r')],
  ['namespace import dr', { 'app/u/route.ts': "import * as m from '@/server/http/define-route.ts';\nconst r=m.defineRoute({}); export const GET=r.GET;" }, e('app/u/route.ts', 'namespace import of define-route', 'defineRoute')],
  ['HEAD export', { 'app/z/route.ts': `${I}export const HEAD=r.HEAD;` }, e('app/z/route.ts', 'method not returned by defineRoute', 'HEAD')],
  ['OPTIONS export', { 'app/z2/route.ts': `${I}export const OPTIONS=r.OPTIONS;` }, e('app/z2/route.ts', 'method not returned by defineRoute', 'OPTIONS')],
  ['as wrapper', { 'app/z3/route.ts': `${I}export const GET=r.GET as any;` }, e('app/z3/route.ts', 'as wrapper not allowed', 'GET')],
  ['route exported', { 'app/z6/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nexport const routes=defineRoute({}); export const GET=routes.GET;" }, e('app/z6/route.ts', 'route object exported', 'routes')],
  ['eval call', { 'app/z7/route.ts': `${I}eval('1'); export const GET=r.GET;` }, e('app/z7/route.ts', 'eval is not allowed in route files', 'eval')],
  ['bad config literal', { 'app/z9/route.ts': `${I}export const GET=r.GET; export const runtime=\`x\`;` }, e('app/z9/route.ts', 'non-literal config export', 'runtime')],
  ['zero routes', {}, 'no route files discovered', ['no route files discovered']],
];

test('check-routes rows', () => {
  for (const [name, files, needle, exact] of rows) {
    const r = studio(files);
    if (needle === null) {
      assert.equal(r.ok, true, name);
      assert.equal(r.errors.length, 0, name);
    } else if (needle === 'no route files discovered') {
      assert.deepEqual(r.errors, exact ?? [needle], name);
    } else {
      assert.equal(r.ok, false, name);
      const hit = r.errors.some((x) => x === needle || x.includes(needle.split(': ').slice(1).join(': ')));
      assert.ok(r.errors.includes(needle) || hit, `${name} missing ${needle} in ${JSON.stringify(r.errors)}`);
      if (exact) assert.deepEqual(r.errors, exact, name);
    }
  }
});

test('discovery eight extensions and skip', () => {
  const dr = "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET;";
  const files = {
    'app/(g)/a/[id]/route.ts': dr,
    'app/b/route.js': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const POST=r.POST;",
    'app/c/route.tsx': `${dr}export const PUT=r.PUT;`,
    'app/d/route.mts': `${dr}export const PATCH=r.PATCH;`,
    'app/e/route.cts': `${dr}export const DELETE=r.DELETE;`,
    'app/f/route.mjs': dr,
    'app/g/route.cjs': dr,
    'app/h/route.jsx': dr,
    'app/node_modules/route.ts': dr,
    'app/.hidden/route.ts': dr,
    'app/i/route.d.ts': dr,
    'app/j/route.test.ts': dr,
  };
  const r = studio(files);
  assert.equal(r.discovered.length, 8);
  assert.deepEqual(r.discovered, [
    'app/(g)/a/[id]/route.ts', 'app/b/route.js', 'app/c/route.tsx', 'app/d/route.mts',
    'app/e/route.cts', 'app/f/route.mjs', 'app/g/route.cjs', 'app/h/route.jsx',
  ]);
  assert.equal(r.ok, true);
});

test('parse error', () => {
  const r = studio({ 'app/bad/route.ts': 'export const GET = {{{' });
  assert.deepEqual(r.errors, [e('app/bad/route.ts', 'parse error', '*')]);
});

after(() => { for (const d of roots) rmSync(d, { recursive: true, force: true }); });