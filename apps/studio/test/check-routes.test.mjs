import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

import { checkRoutes } from '../scripts/check-routes.mjs';

const roots = [];
const DR = 'export function defineRoute(){return{GET:()=>{},POST:()=>{},PUT:()=>{},PATCH:()=>{},DELETE:()=>{}};}\n';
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
  ['pass wrapped', { 'app/api/x/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET;" }, null],
  ['pass as alias', { 'app/a/route.ts': "import { defineRoute as dr } from '../../src/server/http/define-route.ts';\nconst r=dr({}); export const GET=r.GET;" }, null],
  ['pass rel no ext', { 'app/b/route.ts': "import { defineRoute } from '../../src/server/http/define-route';\nconst r=defineRoute({}); export const POST=r.POST;" }, null],
  ['pass inline', { 'app/c/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nexport const GET=defineRoute<1>({}).GET; export const runtime='nodejs';" }, null],
  ['pass types', { 'app/e/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\ntype T=1; export type { T }; export interface I{x:number}; const r=defineRoute({}); export const GET=r.GET;" }, null],
  ['call apply', { 'app/e3/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nexport const GET=defineRoute({}).GET.call(null);" }, 'unwrapped method export GET'],
  ['ternary export', { 'app/e4/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); const c=1; export const GET=c?r.GET:r.POST;" }, 'unwrapped method export GET'],
  ['typeof audit', { 'app/e5/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); type X=typeof r; export const GET=r.GET;" }, 'route object used outside export bindings r'],
  ['paren wrap', { 'app/e6/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=(r.GET);" }, 'parenthesized export not allowed GET'],
  ['raw function', { 'app/g/route.ts': 'export async function GET(){}' }, 'unwrapped method export GET'],
  ['raw const', { 'app/h/route.ts': 'const h=1; export const GET=h;' }, 'unwrapped method export GET'],
  ['export default', { 'app/i/route.ts': 'export default 1;' }, 'export default not allowed default'],
  ['export star', { 'app/j/route.ts': "export * from './x';" }, 're-export from module not allowed'],
  ['re-export mod', { 'app/k/route.ts': "export { GET } from './h';" }, 're-export from module not allowed'],
  ['export as GET', { 'app/l/route.ts': 'const h=1; export { h as GET };' }, 'disallowed export GET'],
  ['destructure', { 'app/m/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const { GET }=r;" }, 'destructured export not allowed'],
  ['empty file', { 'app/n/route.ts': '' }, 'no method export *'],
  ['wrong module', { 'app/o/route.ts': "import { defineRoute } from '@/server/http/fake-route.ts';\nconst r=defineRoute({}); export const GET=r.GET;" }, 'defineRoute not imported from real module r'],
  ['local defineRoute', { 'app/p/route.ts': 'function defineRoute(){return{GET:1}} const r=defineRoute({}); export const GET=r.GET;' }, 'defineRoute not imported from real module r'],
  ['dup import fn', { 'app/q/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nfunction defineRoute(){} const r=defineRoute({}); export const GET=r.GET;" }, 'duplicate local defineRoute defineRoute'],
  ['iife param', { 'app/r/route.ts': 'const r=(function(defineRoute){return defineRoute({});})(function(){return{GET:()=>{}}}); export const GET=r.GET;' }, 'defineRoute not imported from real module r'],
  ['import type', { 'app/s/route.ts': "import type { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({} as never); export const GET=(r as any).GET;" }, 'type-only defineRoute import defineRoute'],
  ['import type inline', { 'app/t/route.ts': "import { type defineRoute } from '@/server/http/define-route.ts';\nconst r=(null as any); export const GET=r;" }, 'type-only defineRoute import defineRoute'],
  ['namespace import', { 'app/u/route.ts': "import * as m from '@/server/http/define-route.ts';\nconst r=m.defineRoute({}); export const GET=r.GET;" }, 'namespace import of define-route defineRoute'],
  ['method mismatch', { 'app/v/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.POST;" }, 'method mismatch GET'],
  ['let routes', { 'app/w/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nlet r=defineRoute({}); export const GET=r.GET;" }, 'route object not const r'],
  ['assign prop', { 'app/x/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); r.GET=1; export const GET=r.GET;" }, 'route object used outside export bindings r'],
  ['object assign', { 'app/y/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); Object.assign(r,{GET:1}); export const GET=r.GET;" }, 'route object used outside export bindings r'],
  ['HEAD export', { 'app/z/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const HEAD=r.GET;" }, 'method not returned by defineRoute HEAD'],
  ['OPTIONS export', { 'app/z2/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const OPTIONS=r.GET;" }, 'method not returned by defineRoute OPTIONS'],
  ['as wrapper', { 'app/z3/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET as any;" }, 'as wrapper not allowed GET'],
  ['satisfies wrap', { 'app/z4/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET satisfies unknown;" }, 'satisfies wrapper not allowed GET'],
  ['bracket access', { 'app/z5/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r['GET'];" }, 'element access export not allowed GET'],
  ['route exported', { 'app/z6/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nexport const routes=defineRoute({}); export const GET=routes.GET;" }, 'route object exported routes'],
  ['eval call', { 'app/z7/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); eval('1'); export const GET=r.GET;" }, 'eval is not allowed in route files eval'],
  ['new Function', { 'app/z8/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); new Function(''); export const GET=r.GET;" }, 'eval is not allowed in route files Function'],
  ['bad config literal', { 'app/z9/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET; export const runtime=`x`;" }, 'non-literal config export runtime'],
  ['disallowed export', { 'app/za/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET; export function foo(){}" }, 'disallowed export foo'],
  ['export enum', { 'app/zb/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET; export enum E{A}" }, 'export enum not allowed E'],
  ['type reexport', { 'app/zc/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET; export type { T } from 'zod';" }, 'export type re-export not allowed'],
  ['comment fake dr', { 'app/zd/route.ts': '// defineRoute\n export const GET=routes.GET;' }, 'unwrapped method export GET'],
  ['zero routes', {}, 'no route files discovered'],
];

test('check-routes rows', () => {
  for (const [name, files, needle, exact] of rows) {
    const r = studio(files);
    if (needle === null) {
      assert.equal(r.ok, true, name);
      assert.equal(r.errors.length, 0, name);
    } else if (needle === 'no route files discovered') {
      assert.deepEqual(r.errors, [needle], name);
    } else {
      assert.equal(r.ok, false, name);
      const hit = r.errors.some((e) => e.includes(needle));
      assert.ok(hit, `${name} missing ${needle} in ${JSON.stringify(r.errors)}`);
      if (exact) assert.deepEqual(r.errors, exact, name);
    }
  }
});

test('discovery extensions and nesting', () => {
  const files = {
    'app/(g)/a/[id]/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET;",
    'app/_private/b/[...slug]/route.js': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const POST=r.POST;",
    'app/c/route.tsx': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const PUT=r.PUT;",
    'app/d/route.mts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const PATCH=r.PATCH;",
    'app/e/route.cjs': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const DELETE=r.DELETE;",
  };
  const r = studio(files);
  assert.equal(r.discovered.length, 5);
  assert.deepEqual(r.discovered, [
    'app/(g)/a/[id]/route.ts',
    'app/_private/b/[...slug]/route.js',
    'app/c/route.tsx',
    'app/d/route.mts',
    'app/e/route.cjs',
  ]);
  assert.equal(r.ok, true);
});

test('parse error', () => {
  const r = studio({ 'app/bad/route.ts': 'export const GET = {{{' });
  assert.ok(r.errors.some((e) => e.includes('parse error')));
});

after(() => { for (const d of roots) rmSync(d, { recursive: true, force: true }); });