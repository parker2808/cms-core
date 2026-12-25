import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';

import { checkRoutes, checkServerActions, ROUTE_ALLOWLIST } from '../scripts/check-routes.mjs';

const roots = [];
const DR = 'export function defineRoute(){return{GET:()=>{},POST:()=>{},PUT:()=>{},PATCH:()=>{},DELETE:()=>{}};}\n';
const I = "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); ";
const W = `${I}export const GET=r.GET;`;
const RAW = 'export async function GET(){}';
const e = (f, m, x) => `${f}: ${m} ${x}`;
const A = "import { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\n";
const DA = `'use server';\n${A}`;
const AF = (body) => `${DA}${body}`;
const DASTUB = 'export function defineAction(cfg){return async function(){};}\n';
const al = (path, methods, reason = 'fixture') => [{ path, methods, reason }];
function w(root, rel, body) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
}
function studio(files, allowlist = []) {
  const root = mkdtempSync(join(tmpdir(), 'chk-routes-'));
  roots.push(root);
  w(root, 'src/server/http/define-route.ts', DR);
  for (const [rel, body] of Object.entries(files)) w(root, rel, body);
  return checkRoutes({ studioRoot: root, allowlist });
}
function actionStudio(files) {
  const root = mkdtempSync(join(tmpdir(), 'chk-actions-'));
  roots.push(root);
  w(root, 'src/server/http/define-action.ts', DASTUB);
  w(root, 'src/server/http/define-route.ts', DR);
  for (const [rel, body] of Object.entries(files)) w(root, rel, body);
  return checkServerActions({ studioRoot: root });
}

/** @type {[string, Record<string,string>, string|null, string[]?, object[]?, {wrapped?:number,allowlisted?:number,failed?:number}?][]} */
const rows = [
  ['pass wrapped', { 'app/api/x/route.ts': `${I}export const GET=r.GET;` }, null],
  ['pass as alias', { 'app/a/route.ts': "import { defineRoute as dr } from '../../src/server/http/define-route.ts';\nconst r=dr({}); export const GET=r.GET;" }, null],
  ['pass rel no ext', { 'app/b/route.ts': "import { defineRoute } from '../../src/server/http/define-route';\nconst r=defineRoute({}); export const POST=r.POST;" }, null],
  ['pass inline', { 'app/c/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nexport const GET=defineRoute<1>({}).GET; export const runtime='nodejs';" }, null],
  ['pass types', { 'app/e/route.ts': `${I}type T=1; export type { T }; export interface I{x:number}; export const GET=r.GET;` }, null],
  ['pass zod ns', { 'app/pz/route.ts': `${I}import * as z from 'zod'; export const GET=r.GET;` }, null],
  ['ternary export', { 'app/e4/route.ts': `${I}const c=1; export const GET=c?r.GET:r.POST;` }, e('app/e4/route.ts', 'unwrapped method export', 'GET')],
  ['typeof audit', { 'app/e5/route.ts': `${I}type X=typeof r; export const GET=r.GET;` }, e('app/e5/route.ts', 'route object used outside export bindings', 'r')],
  ['paren wrap', { 'app/e6/route.ts': `${I}export const GET=(r.GET);` }, e('app/e6/route.ts', 'parenthesized export not allowed', 'GET')],
  ['raw const', { 'app/h/route.ts': 'const h=1; export const GET=h;' }, e('app/h/route.ts', 'unwrapped method export', 'GET')],
  ['export as GET', { 'app/l/route.ts': 'const h=1; export { h as GET };' }, e('app/l/route.ts', 'disallowed export', 'GET')],
  ['empty file', { 'app/n/route.ts': '' }, e('app/n/route.ts', 'no method export', '*'), [e('app/n/route.ts', 'no method export', '*')]],
  ['local defineRoute', { 'app/p/route.ts': 'function defineRoute(){return{GET:1}} const r=defineRoute({}); export const GET=r.GET;' }, e('app/p/route.ts', 'defineRoute not imported from real module', 'r')],
  ['dup import fn', { 'app/q/route.ts': `${I}function defineRoute(){} export const GET=r.GET;` }, e('app/q/route.ts', 'duplicate local defineRoute', 'defineRoute')],
  ['iife param', { 'app/r/route.ts': 'const r=(function(defineRoute){return defineRoute({});})(function(){return{GET:()=>{}}}); export const GET=r.GET;' }, e('app/r/route.ts', 'defineRoute not imported from real module', 'r')],
  ['import type', { 'app/s/route.ts': "import type { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({} as never); export const GET=(r as any).GET;" }, e('app/s/route.ts', 'type-only defineRoute import', 'defineRoute')],
  ['import type inline', { 'app/t/route.ts': "import { type defineRoute } from '@/server/http/define-route.ts';\nconst r=(null as any); export const GET=r;" }, e('app/t/route.ts', 'type-only defineRoute import', 'defineRoute')],
  ['method mismatch', { 'app/v/route.ts': `${I}export const GET=r.POST;` }, e('app/v/route.ts', 'method mismatch', 'GET')],
  ['let r', { 'app/w/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nlet r=defineRoute({}); export const GET=r.GET;" }, e('app/w/route.ts', 'route object not const', 'r')],
  ['assign prop', { 'app/x/route.ts': `${I}r.GET=1; export const GET=r.GET;` }, e('app/x/route.ts', 'route object used outside export bindings', 'r')],
  ['object assign', { 'app/y/route.ts': `${I}Object.assign(r,{GET:1}); export const GET=r.GET;` }, e('app/y/route.ts', 'route object used outside export bindings', 'r')],
  ['satisfies wrap', { 'app/z4/route.ts': `${I}export const GET=r.GET satisfies unknown;` }, e('app/z4/route.ts', 'satisfies wrapper not allowed', 'GET')],
  ['bracket access', { 'app/z5/route.ts': `${I}export const GET=r['GET'];` }, e('app/z5/route.ts', 'element access export not allowed', 'GET')],
  ['new Function', { 'app/z8/route.ts': `${I}new Function(''); export const GET=r.GET;` }, e('app/z8/route.ts', 'eval is not allowed in route files', 'Function')],
  ['disallowed export fn', { 'app/za/route.ts': `${I}export function foo(){} export const GET=r.GET;` }, e('app/za/route.ts', 'disallowed export', 'foo')],
  ['export enum', { 'app/zb/route.ts': `${I}export enum E{A}; export const GET=r.GET;` }, e('app/zb/route.ts', 'export enum not allowed', 'E')],
  ['type reexport', { 'app/zc/route.ts': `${I}export type { T } from 'zod'; export const GET=r.GET;` }, e('app/zc/route.ts', 'export type re-export not allowed', '*')],
  ['comment fake dr', { 'app/zd/route.ts': '// defineRoute\n export const GET=routes.GET;' }, e('app/zd/route.ts', 'unwrapped method export', 'GET')],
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
  ['allow entry empty methods', { 'app/w/route.ts': W }, 'allowlist entry invalid app/w/route.ts', ['allowlist entry invalid app/w/route.ts'], al('app/w/route.ts', [])],
  ['allow entry HEAD method', { 'app/w/route.ts': W }, 'allowlist entry invalid app/w/route.ts', ['allowlist entry invalid app/w/route.ts'], al('app/w/route.ts', ['HEAD'])],
  ['allow entry empty reason', { 'app/w/route.ts': W }, 'allowlist entry invalid app/w/route.ts', ['allowlist entry invalid app/w/route.ts'], al('app/w/route.ts', ['GET'], '')],
  ['allow entry dup method', { 'app/w/route.ts': W }, 'allowlist entry invalid app/dup/route.ts', ['allowlist entry invalid app/dup/route.ts'], al('app/dup/route.ts', ['GET', 'GET'])],
  ['allow null entry', { 'app/w/route.ts': W, 'app/a1/route.ts': RAW }, null, ['allowlist entry invalid (no path)'], [null, ...al('app/a1/route.ts', ['GET'])]],
  ['allow outside src', { 'app/w/route.ts': W }, 'allowlist path outside app/ src/x/route.ts', ['allowlist path outside app/ src/x/route.ts'], al('src/x/route.ts', ['GET'])],
  ['allow outside parent', { 'app/w/route.ts': W }, 'allowlist path outside app/ ../x/route.ts', ['allowlist path outside app/ ../x/route.ts'], al('../x/route.ts', ['GET'])],
  ['allow outside absolute', { 'app/w/route.ts': W }, 'allowlist path outside app/ /tmp/x/route.ts', ['allowlist path outside app/ /tmp/x/route.ts'], al('/tmp/x/route.ts', ['GET'])],
  ['allow outside dotdot', { 'app/w/route.ts': W }, 'allowlist path outside app/ app/../x/route.ts', ['allowlist path outside app/ app/../x/route.ts'], al('app/../x/route.ts', ['GET'])],
  ['allow outside empty seg', { 'app/w/route.ts': W }, 'allowlist path outside app/ app//x/route.ts', ['allowlist path outside app/ app//x/route.ts'], al('app//x/route.ts', ['GET'])],
  ['allow outside dot prefix', { 'app/w/route.ts': W }, 'allowlist path outside app/ ./app/x/route.ts', ['allowlist path outside app/ ./app/x/route.ts'], al('./app/x/route.ts', ['GET'])],
  ['allow outside backslash', { 'app/w/route.ts': W }, 'allowlist path outside app/ app\\x\\route.ts', ['allowlist path outside app/ app\\x\\route.ts'], al('app\\x\\route.ts', ['GET'])],
  ['allow outside backslash mid', { 'app/w/route.ts': W }, null, ['allowlist path outside app/ app/x\\route.ts'], al('app/x\\route.ts', ['GET'])],
  ['allow outside dot seg', { 'app/w/route.ts': W }, null, ['allowlist path outside app/ app/./x/route.ts'], al('app/./x/route.ts', ['GET'])],
  ['allow bracket ok', { 'app/api/auth/[...x]/route.ts': RAW }, null, null, al('app/api/auth/[...x]/route.ts', ['GET']), { allowlisted: 1 }],
  ['allow duplicate entry', { 'app/dup/route.ts': W }, 'duplicate allowlist entry app/dup/route.ts', ['duplicate allowlist entry app/dup/route.ts'], [...al('app/dup/route.ts', ['GET']), ...al('app/dup/route.ts', ['GET'])]],
  ['allow nonexistent', { 'app/w/route.ts': W }, 'allowlist file does not exist app/missing/route.ts', ['allowlist file does not exist app/missing/route.ts'], al('app/missing/route.ts', ['GET'])],
  ['allow not discovered', { 'app/w/route.ts': W, 'app/.hidden/route.ts': RAW }, 'allowlist path not discovered app/.hidden/route.ts', ['allowlist path not discovered app/.hidden/route.ts'], al('app/.hidden/route.ts', ['GET'])],
  ['allow mismatch extra', { 'app/w/route.ts': W, 'app/m/route.ts': `${I}export const GET=r.GET; export const PUT=r.PUT;` }, null, ['allowlist method set mismatch app/m/route.ts declared GET actual GET,PUT'], al('app/m/route.ts', ['GET']), { wrapped: 1, failed: 1 }],
  ['allow mismatch missing', { 'app/w/route.ts': W, 'app/m2/route.ts': RAW }, null, ['allowlist method set mismatch app/m2/route.ts declared GET,POST actual GET'], al('app/m2/route.ts', ['GET', 'POST']), { wrapped: 1, failed: 1 }],
  ['allow stale wrapped', { 'app/w/route.ts': W, 'app/stale/route.ts': W }, 'stale allowlist entry app/stale/route.ts', ['stale allowlist entry app/stale/route.ts'], al('app/stale/route.ts', ['GET']), { wrapped: 1, failed: 1 }],
  ['allow struct default', { 'app/w/route.ts': W, 'app/a/route.ts': 'export default 1;\nexport async function GET(){}' }, e('app/a/route.ts', 'export default not allowed', 'default'), [e('app/a/route.ts', 'export default not allowed', 'default')], al('app/a/route.ts', ['GET']), { failed: 1 }],
  ['allow default async fn', { 'app/w/route.ts': W, 'app/b/route.ts': 'export default async function GET(){} export async function POST(){}' }, null, [e('app/b/route.ts', 'export default not allowed', 'default'), 'allowlist method set mismatch app/b/route.ts declared GET,POST actual POST'], al('app/b/route.ts', ['GET', 'POST'])],
  ['allow struct star', { 'app/w/route.ts': W, 'app/c/route.ts': "export * from './x';" }, e('app/c/route.ts', 'export star not allowed', '*'), [e('app/c/route.ts', 'export star not allowed', '*'), 'allowlist method set mismatch app/c/route.ts declared GET actual (none)'], al('app/c/route.ts', ['GET'])],
  ['allow struct reexport', { 'app/w/route.ts': W, 'app/d/route.ts': "export { GET } from './h';" }, e('app/d/route.ts', 're-export from module not allowed', '*'), [e('app/d/route.ts', 're-export from module not allowed', '*'), 'allowlist method set mismatch app/d/route.ts declared GET actual (none)'], al('app/d/route.ts', ['GET'])],
  ['allow struct class', { 'app/w/route.ts': W, 'app/e/route.ts': 'export class C{}' }, e('app/e/route.ts', 'disallowed export', 'C'), [e('app/e/route.ts', 'disallowed export', 'C'), 'allowlist method set mismatch app/e/route.ts declared GET actual (none)'], al('app/e/route.ts', ['GET'])],
  ['allow struct eval', { 'app/w/route.ts': W, 'app/f/route.ts': "eval('1'); export async function GET(){}" }, e('app/f/route.ts', 'eval is not allowed in route files', 'eval'), [e('app/f/route.ts', 'eval is not allowed in route files', 'eval')], al('app/f/route.ts', ['GET'])],
  ['allow struct new Function', { 'app/w/route.ts': W, 'app/nf/route.ts': "new Function(''); export async function GET(){}" }, e('app/nf/route.ts', 'eval is not allowed in route files', 'Function'), [e('app/nf/route.ts', 'eval is not allowed in route files', 'Function')], al('app/nf/route.ts', ['GET'])],
  ['allow HEAD extra', { 'app/w/route.ts': W, 'app/g/route.ts': 'export async function GET(){} export async function HEAD(){}' }, e('app/g/route.ts', 'method not returned by defineRoute', 'HEAD'), [e('app/g/route.ts', 'method not returned by defineRoute', 'HEAD')], al('app/g/route.ts', ['GET'])],
  ['allow no method', { 'app/w/route.ts': W, 'app/h/route.ts': "export const runtime='nodejs';" }, null, [e('app/h/route.ts', 'no method export', '*'), 'allowlist method set mismatch app/h/route.ts declared GET actual (none)'], al('app/h/route.ts', ['GET'])],
  ['allow let GET', { 'app/w/route.ts': W, 'app/i/route.ts': `${I}export let GET=r.GET;` }, e('app/i/route.ts', 'method export not const', 'GET'), [e('app/i/route.ts', 'method export not const', 'GET')], al('app/i/route.ts', ['GET'])],
  ['allow destructure ok', { 'app/w/route.ts': W, 'app/k/route.ts': 'const handlers={GET:()=>{},POST:()=>{}}; export const { GET, POST }=handlers;' }, null, null, al('app/k/route.ts', ['GET', 'POST'])],
  ['allow destructure rename', { 'app/w/route.ts': W, 'app/j/route.ts': 'export const { GET: x, POST } = { GET: 1, POST: 2 };' }, null, [e('app/j/route.ts', 'disallowed export', 'x'), 'allowlist method set mismatch app/j/route.ts declared GET,POST actual POST'], al('app/j/route.ts', ['GET', 'POST'])],
  ['allow rest GET', { 'app/w/route.ts': W, 'app/r/route.ts': 'const h={GET:1}; export const { ...GET }=h;' }, null, [e('app/r/route.ts', 'disallowed export', '...'), 'allowlist method set mismatch app/r/route.ts declared GET actual (none)'], al('app/r/route.ts', ['GET']), { wrapped: 1, failed: 1 }],
  ['allow let destructure GET', { 'app/w/route.ts': W, 'app/ld/route.ts': 'const h={GET:1,POST:2}; export let { GET }=h;' }, null, [e('app/ld/route.ts', 'method export not const', 'GET')], al('app/ld/route.ts', ['GET'])],
  ['allow var destructure GET', { 'app/w/route.ts': W, 'app/vd/route.ts': 'const h={GET:1}; export var { GET }=h;' }, null, [e('app/vd/route.ts', 'method export not const', 'GET')], al('app/vd/route.ts', ['GET'])],
  ['allow fn exports ok', { 'app/w/route.ts': W, 'app/l/route.ts': 'export async function GET(){} export async function POST(){}' }, null, null, al('app/l/route.ts', ['GET', 'POST'])],
  ['allow config fn ok', { 'app/w/route.ts': W, 'app/m/route.ts': "export const runtime='nodejs';\nexport async function GET(){}" }, null, null, al('app/m/route.ts', ['GET'])],
  ['allow runtime template', { 'app/w/route.ts': W, 'app/n/route.ts': `${I}export const GET=r.GET; export const runtime=\`x\`;` }, e('app/n/route.ts', 'non-literal config export', 'runtime'), [e('app/n/route.ts', 'non-literal config export', 'runtime')], al('app/n/route.ts', ['GET'])],
  ['allow counts', { 'app/w/route.ts': W, 'app/a1/route.ts': RAW, 'app/a2/route.ts': 'export async function POST(){}' }, null, null, [...al('app/a1/route.ts', ['GET']), ...al('app/a2/route.ts', ['POST'])], { wrapped: 1, allowlisted: 2, failed: 0 }],
  ['allow raw type let ok', { 'app/w/route.ts': W, 'app/raw/route.ts': "import type { defineRoute } from '@/server/http/define-route.ts';\nlet r=1;\nexport async function GET(){}" }, null, null, al('app/raw/route.ts', ['GET']), { wrapped: 1, allowlisted: 1 }],
  ['allow normal regression', { 'app/ok/route.ts': RAW, 'app/bad/route.ts': 'export async function GET(){}' }, null, [e('app/bad/route.ts', 'unwrapped method export', 'GET')], al('app/ok/route.ts', ['GET']), { allowlisted: 1, failed: 1 }],
  ['default fn named', { 'app/w/route.ts': W, 'app/df/route.ts': 'export default function GET(){}' }, null, [e('app/df/route.ts', 'export default not allowed', 'default')]],
  ['default fn anon', { 'app/w/route.ts': W, 'app/da/route.ts': 'export default async function(){}' }, null, [e('app/da/route.ts', 'export default not allowed', 'default')]],
];

const actionRows = [
  ['action pass ts', { 'src/p.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const a = defineAction(cfg);" }, null],
  ['action pass dquote', { 'src/pd.ts': "\"use server\";\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const a = defineAction(cfg);" }, null],
  ['action pass tsx', { 'src/p.tsx': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const a = defineAction(cfg);" }, null],
  ['action pass js', { 'src/p.js': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const a = defineAction(cfg);" }, null],
  ['action pass mjs', { 'src/p.mjs': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const a = defineAction(cfg);" }, null],
  ['action pass alias', { 'src/al.ts': "'use server';\nimport { defineAction as d } from '@/server/http/define-action.ts';\nconst cfg={};\nexport const a=d(cfg);" }, null],
  ['action pass rel no ext', { 'src/rl.ts': "'use server';\nimport { defineAction } from './server/http/define-action';\nconst cfg={};\nexport const a=defineAction(cfg);" }, null],
  ['action pass rel ts', { 'src/rt.ts': "'use server';\nimport { defineAction } from './server/http/define-action.ts';\nconst cfg={};\nexport const a=defineAction(cfg);" }, null],
  ['action pass types', { 'src/ty.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport type T=1; export interface I{x:number}; export const a = defineAction(cfg);" }, null],
  ['action pass export type', { 'src/et.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\ntype T=1;\nexport { type T };\nexport const a = defineAction(cfg);" }, null],
  ['action plain fns', { 'src/pl.ts': "import { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport function foo(){}" }, null],
  ['action directive not top', { 'src/mt.ts': "import { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nconst x=1;\n'use server';\nexport const ok = defineAction(cfg);\nexport async function bad(){}" }, null],
  ['action async fn', { 'src/n1.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport async function x(){}" }, null, [e('src/n1.ts', 'unwrapped server action export', 'x')]],
  ['action sync fn', { 'src/n2.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport function x(){}" }, null, [e('src/n2.ts', 'unwrapped server action export', 'x')]],
  ['action default', { 'src/n3.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport default 1;" }, null, [e('src/n3.ts', 'unwrapped server action export', 'default')]],
  ['action export named', { 'src/n4.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);const x=1; export { x };" }, null, [e('src/n4.ts', 'unwrapped server action export', 'x')]],
  ['action reexport', { 'src/n5.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport { x } from './y';" }, null, [e('src/n5.ts', 'unwrapped server action export', '*')]],
  ['action export star', { 'src/n6.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport * from './y';" }, null, [e('src/n6.ts', 'unwrapped server action export', '*')]],
  ['action class', { 'src/n7.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport class C{}" }, null, [e('src/n7.ts', 'unwrapped server action export', 'C')]],
  ['action enum', { 'src/n8.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport enum E{A}" }, null, [e('src/n8.ts', 'unwrapped server action export', 'E')]],
  ['action namespace', { 'src/n9.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport namespace N{}" }, null, [e('src/n9.ts', 'unwrapped server action export', 'N')]],
  ['action declare', { 'src/na.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport declare const x:1;" }, null, [e('src/na.ts', 'unwrapped server action export', 'x')]],
  ['action destructure', { 'src/nb.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const {a}=cfg;" }, null, [e('src/nb.ts', 'unwrapped server action export', '?')]],
  ['action let export', { 'src/nc.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport let a=defineAction(cfg);" }, null, [e('src/nc.ts', 'unwrapped server action export', 'a')]],
  ['action raw const', { 'src/nd.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=1;" }, null, [e('src/nd.ts', 'unwrapped server action export', 'a')]],
  ['action ternary', { 'src/ne.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=1?defineAction(cfg):defineAction(cfg);" }, null, [e('src/ne.ts', 'unwrapped server action export', 'a')]],
  ['action as wrap', { 'src/nf.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=defineAction(cfg) as any;" }, null, [e('src/nf.ts', 'unwrapped server action export', 'a')]],
  ['action satisfies', { 'src/ng.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=defineAction(cfg) satisfies unknown;" }, null, [e('src/ng.ts', 'unwrapped server action export', 'a')]],
  ['action paren', { 'src/nh.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=(defineAction(cfg));" }, null, [e('src/nh.ts', 'unwrapped server action export', 'a')]],
  ['action bracket', { 'src/ni.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=defineAction[cfg];" }, null, [e('src/ni.ts', 'unwrapped server action export', 'a')]],
  ['action multi decl', { 'src/nj.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=defineAction(cfg),b=1;" }, null, [e('src/nj.ts', 'multi-declarator export is not allowed in server action files', '*')]],
  ['action no export', { 'src/nk.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\n" }, null, [e('src/nk.ts', 'no action export', '*')]],
  ['action type import', { 'src/nl.ts': "'use server';\nimport { type defineAction } from '@/server/http/define-action.ts';\nimport { defineAction as okFn } from '@/server/http/define-action.ts';\nconst cfg={};\nexport const ok = okFn(cfg);\nexport const a = defineAction(cfg);" }, null, [e('src/nl.ts', 'unwrapped server action export', 'a')]],
  ['action ns import several errors', { 'src/nm.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nimport * as m from '@/server/http/define-action.ts';\nconst cfg={};\nexport const ok = defineAction(cfg);\nexport const a = m.defineAction(cfg);" }, null, [e('src/nm.ts', 'defineAction must be imported from src/server/http/define-action.ts', 'defineAction'), e('src/nm.ts', 'unwrapped server action export', 'a')]],
  ['action local dup', { 'src/nn.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg={};\nfunction defineAction(){};\nexport const ok=defineAction(cfg);\nexport const a=defineAction(cfg);" }, null, [e('src/nn.ts', 'defineAction must be imported from src/server/http/define-action.ts', 'defineAction')]],
  ['action iife param', { 'src/no.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=((defineAction)=>defineAction(cfg))(defineAction);" }, null, [e('src/no.ts', 'unwrapped server action export', 'a')]],
  ['action wrong module several errors', { 'src/np.ts': "'use server';\nimport { defineAction } from '@/server/http/fake.ts';\nimport { defineAction as d2 } from '@/server/http/define-action.ts';\nconst cfg={};\nexport const ok=d2(cfg);\nexport const a=defineAction(cfg);" }, null, [e('src/np.ts', 'defineAction must be imported from src/server/http/define-action.ts', 'defineAction'), e('src/np.ts', 'unwrapped server action export', 'a')]],
  ['action defineRoute', { 'src/nq.ts': "'use server';\nimport { defineRoute } from '@/server/http/define-route.ts';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg={};\nexport const ok = defineAction(cfg);\nexport const a = defineRoute({});" }, null, [e('src/nq.ts', 'unwrapped server action export', 'a')]],
  ['action deps second', { 'src/nr.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=defineAction(cfg,{});" }, null, [e('src/nr.ts', 'defineAction takes exactly one argument', 'a')]],
  ['action spread arg', { 'src/ns.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=defineAction(...[cfg]);" }, null, [e('src/ns.ts', 'defineAction takes exactly one argument', 'a')]],
  ['action optional call', { 'src/nt.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=defineAction?.(cfg);" }, null, [e('src/nt.ts', 'defineAction takes exactly one argument', 'a')]],
  ['action call apply', { 'src/nu.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=defineAction.call(null,cfg);" }, null, [e('src/nu.ts', 'defineAction takes exactly one argument', 'a')]],
  ['action eval', { 'src/nv.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);eval(''); export const a=defineAction(cfg);" }, null, [e('src/nv.ts', 'eval is not allowed in server action files', 'eval')]],
  ['action new Function', { 'src/nw.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);new Function(''); export const a=defineAction(cfg);" }, null, [e('src/nw.ts', 'eval is not allowed in server action files', 'Function')]],
  ['action fn level arrow', { 'src/nx.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);const f=()=>{'use server';}; export const a=defineAction(cfg);" }, null, [e('src/nx.ts', 'function-level use server directive is not allowed', 'fn')]],
  ['action fn level method', { 'src/ny.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);const o={m(){'use server';}}; export const a=defineAction(cfg);" }, null, [e('src/ny.ts', 'function-level use server directive is not allowed', 'fn')]],
  ['action fn level nested', { 'src/nz.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);function f(){function g(){'use server';}} export const a=defineAction(cfg);" }, null, [e('src/nz.ts', 'function-level use server directive is not allowed', 'fn')]],
  ['action fn level route', { 'app/api/x/route.ts': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET;\nconst f=()=>{'use server';};" }, null, [e('app/api/x/route.ts', 'function-level use server directive is not allowed', 'fn')]],
  ['action cjs module exports', { 'src/c1.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);module.exports={};" }, null, [e('src/c1.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs exports dot', { 'src/c2.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexports.x=1;" }, null, [e('src/c2.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action export equals', { 'src/c3.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport = 1;" }, null, [e('src/c3.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action zero ok', { 'src/z0.ts': "import { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const x=1;" }, null],
  ['action parse error', { 'src/bad.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a = {{{" }, null, [e('src/bad.ts', 'parse error', '*')]],
  ['action multi let', { 'src/mul.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport let a=defineAction(cfg),b=defineAction(cfg);" }, null, [e('src/mul.ts', 'multi-declarator export is not allowed in server action files', '*')]],
  ['action multi var', { 'src/muv.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport var a=defineAction(cfg),b=1;" }, null, [e('src/muv.ts', 'multi-declarator export is not allowed in server action files', '*')]],
  ['action cjs mod dot x', { 'src/cmx.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nmodule.exports.x=1;" }, null, [e('src/cmx.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs exports bracket', { 'src/ce.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexports['x']=1;" }, null, [e('src/ce.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs module bracket', { 'src/cmb.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nmodule['exports']=1;" }, null, [e('src/cmb.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs object assign exports first', { 'src/coef.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nObject.assign(exports, {x:1});" }, null, [e('src/coef.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs object assign', { 'src/coa.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nObject.assign(module.exports, {x:1});" }, null, [e('src/coa.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs nested block', { 'src/cnb.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nif(1){module.exports=1;}" }, null, [e('src/cnb.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs satisfies unwrap', { 'src/csu.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n(module.exports satisfies any).x=1;" }, null, [e('src/csu.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs for in', { 'src/cfi.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nconst o={}; for (exports.x in o){}" }, null, [e('src/cfi.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs destructure object', { 'src/cdo.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n({a: module.exports.x} = {a:1});" }, null, [e('src/cdo.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs destructure array', { 'src/cda.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n[module.exports.x] = [1];" }, null, [e('src/cda.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs shadow exports fn', { 'src/sh.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nfunction g(exports){exports.x=1;}" }, null, [e('src/sh.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs destructure rest', { 'src/cdr.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n({...module.exports.x} = {});" }, null, [e('src/cdr.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs destructure nested', { 'src/cdn.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n({a: {b: module.exports.x}} = {a:{b:1}});" }, null, [e('src/cdn.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs destructure default leaf several errors', { 'src/cdd.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n({a: module.exports.x = 1} = {});" }, null, [e('src/cdd.ts', 'commonjs export is not allowed in server action files', '*'), e('src/cdd.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs destructure safe', { 'src/cds.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nlet q; ({a: q} = {a:1});" }, null],
  ['action cjs object assign cast', { 'src/coac.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nObject.assign((module as any).exports, {x:1});" }, null, [e('src/coac.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs as module', { 'src/cam.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n(module as any).exports = {};" }, null, [e('src/cam.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs as exports', { 'src/cae.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n(module.exports as any).x = 1;" }, null, [e('src/cae.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs type assert exports', { 'src/cte.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n(<any>exports).x = 1;" }, null, [e('src/cte.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs nonnull module', { 'src/cnn.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nmodule!.exports.x = 1;" }, null, [e('src/cnn.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs for of', { 'src/cfo.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nfor (module.exports.x of [() => {}]) {}" }, null, [e('src/cfo.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs compound plus', { 'src/ccp.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nmodule.exports.x += 1;" }, null, [e('src/ccp.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs logical or assign', { 'src/clor.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nmodule.exports.x ||= () => {};" }, null, [e('src/clor.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs logical and assign', { 'src/cland.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nmodule.exports.x &&= () => {};" }, null, [e('src/cland.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs nullish assign exports', { 'src/clne.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexports ??= {};" }, null, [e('src/clne.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs nullish assign dot', { 'src/clnd.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nmodule.exports.x ??= () => {};" }, null, [e('src/clnd.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs shorthand exports', { 'src/cshe.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n({exports} = {exports: {}});" }, null, [e('src/cshe.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs shorthand module', { 'src/cshm.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n({module} = {module: {}});" }, null, [e('src/cshm.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs array spread assign', { 'src/casp.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\n[...module.exports.x] = [];" }, null, [e('src/casp.ts', 'commonjs export is not allowed in server action files', '*')]],
  ['action cjs object assign read ok', { 'src/coar.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nconst t = {}; Object.assign(t, module.exports);" }, null],
  ['action pass ns wrong import', { 'src/nwi.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nimport * as m from './wrong';\nconst cfg = {};\nexport const ok = defineAction(cfg);" }, null],
  ['action fn level use strict ok', { 'src/fus.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nfunction f() { 'use strict'; }" }, null],
  ['action cjs cfg positive', { 'src/pos.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nconst cfg2={module:{exports:{}}}; cfg2.module.exports.x=1;" }, null],
  ['action export import ns', { 'src/ein.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport import z = NS.q;" }, null, [e('src/ein.ts', 'unwrapped server action export', 'z')]],
  ['action export import console', { 'src/eic.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport import q = console;" }, null, [e('src/eic.ts', 'unwrapped server action export', 'q')]],
  ['action export type from', { 'src/etf.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport type {T} from './x';" }, null, [e('src/etf.ts', 'unwrapped server action export', '*')]],
  ['action inline type import', { 'src/iti.ts': "'use server';\nimport { type defineAction, defineAction } from '@/server/http/define-action.ts';\nconst cfg={};\nexport const ok = defineAction(cfg);\nexport const a = defineAction(cfg);" }, null],
  ['action local const defineAction', { 'src/lcd.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nconst defineAction = 1;\nexport const a = defineAction(cfg);" }, null, [e('src/lcd.ts', 'defineAction must be imported from src/server/http/define-action.ts', 'defineAction')]],
  ['action export var single', { 'src/evs.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport var a=defineAction(cfg);" }, null, [e('src/evs.ts', 'unwrapped server action export', 'a')]],
  ['action unwrapped mts', { 'src/um.mts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport async function x(){}" }, null, [e('src/um.mts', 'unwrapped server action export', 'x')]],
  ['action unwrapped cjs', { 'src/uc.cjs': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport async function x(){}" }, null, [e('src/uc.cjs', 'unwrapped server action export', 'x')]],
  ['action eval non action ok', { 'src/eno.ts': "import { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\neval('');\nexport function foo(){}" }, null],
  ['action export type clause', { 'src/etc.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\ntype T=1;\nexport type {T};\nexport const ok = defineAction(cfg);" }, null],
  ['action export empty', { 'src/ee.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport {};\nexport const ok = defineAction(cfg);" }, null],
  ['action apply export', { 'src/ap.ts': "'use server';\nimport { defineAction } from '@/server/http/define-action.ts';\nconst cfg = {};\nexport const ok = defineAction(cfg);\nexport const a=defineAction.apply(null,[cfg]);" }, null, [e('src/ap.ts', 'defineAction takes exactly one argument', 'a')]],
];

test('check-server-actions rows', () => {
  for (const row of actionRows) {
    const [name, files, , exact] = row;
    const r = actionStudio(files);
    if (exact == null) { assert.equal(r.ok, true, name); assert.equal(r.errors.length, 0, name); }
    else { assert.equal(r.ok, false, name); assert.deepEqual(r.errors, exact, name); }
  }
});

test('check-server-actions type-only inline defineAction import', () => {
  const r = actionStudio({
    'src/t.ts': "'use server';\nimport { type defineAction } from '@/server/http/define-action.ts';\nconst cfg={};\nexport const ok = defineAction(cfg);\nexport async function bad(){}",
  });
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors, [
    e('src/t.ts', 'defineAction must be imported from src/server/http/define-action.ts', 'defineAction'),
    e('src/t.ts', 'unwrapped server action export', 'ok'),
    e('src/t.ts', 'unwrapped server action export', 'bad'),
    e('src/t.ts', 'no action export', '*'),
  ]);
});

test('check-server-actions counts on pass', () => {
  const r = actionStudio({ 'src/p.ts': AF('export const a = defineAction(cfg);') });
  assert.equal(r.counts.actionFiles, 1);
  assert.equal(r.counts.actions, 1);
  assert.deepEqual(r.files, ['src/p.ts']);
});

test('check-server-actions skip node_modules and dot dirs', () => {
  const r = actionStudio({
    'src/only.ts': AF('export const a = defineAction(cfg);'),
    'node_modules/x.ts': AF('export const a = defineAction(cfg);'),
    '.hidden/x.ts': AF('export const a = defineAction(cfg);'),
  });
  assert.ok(r.scanned.includes('src/only.ts'));
  assert.ok(!r.scanned.some((p) => p.includes('node_modules') || p.startsWith('.')));
});

test('check-server-actions app symlink not scanned', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'chk-sa-app-sym-'));
  roots.push(root);
  w(root, 'src/server/http/define-action.ts', DASTUB);
  w(root, 'app/real.ts', AF('export const a = defineAction(cfg);'));
  try {
    symlinkSync(join(root, 'app/real.ts'), join(root, 'app/link.ts'));
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') return t.skip('symlinkSync not permitted');
    throw err;
  }
  const r = checkServerActions({ studioRoot: root });
  assert.equal(r.scanned.includes('app/link.ts'), false);
  assert.ok(r.scanned.includes('app/real.ts'));
  assert.deepEqual(r.errors, []);
});

test('check-server-actions discovery', () => {
  const r = actionStudio({
    'src/only.ts': AF('export const a = defineAction(cfg);'),
    'lib/only.ts': AF('export const a = defineAction(cfg);'),
    'src/generated/skip.ts': AF('export const a = defineAction(cfg);'),
    'other/generated/scan.ts': AF('export const a = defineAction(cfg);'),
    'test/skip.ts': AF('export const a = defineAction(cfg);'),
    'scripts/skip.ts': AF('export const a = defineAction(cfg);'),
    'src/test/scan.ts': AF('export const a = defineAction(cfg);'),
    'src/nested/test/deep.ts': AF('export const a = defineAction(cfg);'),
    'src/x.mts': AF(`export const ok = defineAction(cfg);\nexport const a=defineAction(cfg);`),
  });
  assert.ok(r.scanned.includes('src/only.ts'));
  assert.ok(r.scanned.includes('lib/only.ts'));
  assert.ok(!r.scanned.includes('src/generated/skip.ts'));
  assert.ok(r.scanned.includes('other/generated/scan.ts'));
  assert.ok(!r.scanned.some((p) => p === 'test/skip.ts' || p === 'scripts/skip.ts'));
  assert.ok(r.scanned.includes('src/test/scan.ts'));
  assert.ok(r.scanned.includes('src/nested/test/deep.ts'));
  assert.equal(r.counts.actions, 7);
});

test('check-server-actions symlink src', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'chk-sa-sym-'));
  roots.push(root);
  w(root, 'src/server/http/define-action.ts', DASTUB);
  w(root, 'src/real.ts', AF('export const a = defineAction(cfg);'));
  try {
    symlinkSync(join(root, 'src/real.ts'), join(root, 'src/link.ts'));
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') return t.skip('symlinkSync not permitted');
    throw err;
  }
  const r = checkServerActions({ studioRoot: root });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((x) => x === 'src/link.ts: symlink not allowed in server action scan src/link.ts'));
});

test('check-routes rows', () => {
  for (const row of rows) {
    const [name, files, needle, exact, allowlist, counts] = row;
    const r = studio(files, allowlist ?? []);
    if (counts) {
      if (counts.wrapped != null) assert.equal(r.counts.wrapped, counts.wrapped, name);
      if (counts.allowlisted != null) assert.equal(r.counts.allowlisted, counts.allowlisted, name);
      if (counts.failed != null) assert.equal(r.counts.failed, counts.failed, name);
    }
    if (needle === null && !exact && !counts) {
      assert.equal(r.ok, true, name);
      assert.equal(r.errors.length, 0, name);
    } else if (needle === null && !exact && counts) {
      assert.equal(r.ok, true, name);
    } else if (needle === 'no route files discovered') {
      assert.deepEqual(r.errors, exact ?? [needle], name);
    } else if (exact) {
      assert.equal(r.ok, false, name);
      assert.deepEqual(r.errors, exact, name);
    } else if (needle) {
      assert.equal(r.ok, false, name);
      assert.ok(r.errors.includes(needle), name);
    }
  }
});

test('discovery eight extensions and skip', () => {
  const dr = "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const GET=r.GET;";
  const files = {
    'app/(g)/a/[id]/route.ts': dr,
    'app/_private/b/[...slug]/route.js': "import { defineRoute } from '@/server/http/define-route.ts';\nconst r=defineRoute({}); export const POST=r.POST;",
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
  const r = studio(files, []);
  assert.equal(r.discovered.length, 8);
  assert.deepEqual(r.discovered, [
    'app/(g)/a/[id]/route.ts', 'app/_private/b/[...slug]/route.js', 'app/c/route.tsx', 'app/d/route.mts',
    'app/e/route.cts', 'app/f/route.mjs', 'app/g/route.cjs', 'app/h/route.jsx',
  ]);
  assert.equal(r.ok, true);
});

test('parse error', () => {
  const r = studio({ 'app/bad/route.ts': 'export const GET = {{{' });
  assert.deepEqual(r.errors, [e('app/bad/route.ts', 'parse error', '*')]);
});

function symRoot(dr) {
  const root = mkdtempSync(join(tmpdir(), 'chk-sym-'));
  roots.push(root);
  w(root, 'src/server/http/define-route.ts', DR);
  w(root, 'app/real/route.ts', dr);
  return root;
}

function symAssert(t, title, root, link, rel) {
  try { link(root); } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') return t.skip('symlinkSync not permitted');
    throw err;
  }
  const r = checkRoutes({ studioRoot: root, allowlist: [] });
  assert.deepEqual(r.errors, [`symlink not allowed under app/ ${rel}`], title);
  assert.deepEqual(r.discovered, ['app/real/route.ts'], title);
}

test('symlink route file under app', (t) => symAssert(t, 'symlink route file under app', symRoot(`${I}export const GET=r.GET;`), (root) => {
  mkdirSync(join(root, 'app/link-file'), { recursive: true });
  symlinkSync(join(root, 'app/real/route.ts'), join(root, 'app/link-file/route.ts'));
}, 'app/link-file/route.ts'));

test('symlink directory under app', (t) => symAssert(t, 'symlink directory under app', symRoot(`${I}export const GET=r.GET;`), (root) => {
  symlinkSync(join(root, 'app/real'), join(root, 'app/link-dir'));
}, 'app/link-dir'));

test('symlink non-route file under app', (t) => symAssert(t, 'symlink non-route file under app', symRoot(`${I}export const GET=r.GET;`), (root) => {
  w(root, 'app/plain/readme.txt', 'x');
  mkdirSync(join(root, 'app/other'), { recursive: true });
  symlinkSync(join(root, 'app/plain/readme.txt'), join(root, 'app/other/readme.txt'));
}, 'app/other/readme.txt'));

const studioRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const checkRoutesScript = join(studioRoot, 'scripts', 'check-routes.mjs');
// S6 P8 adds the webhook config and test routes (both defineRoute-wrapped); S6 P5 adds the token routes. Counts below.
// S6 P9 added the Outbox list and resync (both defineRoute): 33 discovered, 27 wrapped.
const countsStdoutLine = 'discovered: 33 wrapped: 27 allowlisted: 6 failed: 0';

test('check-routes real app tree', () => {
  const r = checkRoutes({ studioRoot, allowlist: ROUTE_ALLOWLIST });
  const sa = checkServerActions({ studioRoot });
  assert.equal(sa.ok, true, sa.errors.join('\n'));
  assert.equal(sa.counts.actionFiles, 1);
  assert.equal(sa.counts.actions, 2);
  assert.ok(sa.scanned.length > 0);
  assert.ok(sa.scanned.includes('app/layout.tsx'));
  assert.ok(sa.scanned.includes('src/server/http/define-action.ts'));
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.deepEqual(r.discovered, [
    'app/api/auth/[...nextauth]/route.ts',
    'app/api/cron/housekeeping/route.ts',
    'app/api/delivery/v1/[project]/[channel]/route.ts',
    'app/api/health/route.ts',
    'app/api/studio/_test/project-read/route.ts',
    'app/api/studio/_test/wrapper/route.ts',
    'app/api/studio/drafts/tokens/[scope]/default/revert/route.ts',
    'app/api/studio/drafts/tokens/[scope]/default/route.ts',
    'app/api/studio/drafts/tokens/shared/default/revert/route.ts',
    'app/api/studio/drafts/tokens/shared/default/route.ts',
    'app/api/studio/projects/[key]/archive/route.ts',
    'app/api/studio/projects/[key]/channels/[name]/move/route.ts',
    'app/api/studio/projects/[key]/channels/[name]/route.ts',
    'app/api/studio/projects/[key]/channels/route.ts',
    'app/api/studio/projects/[key]/delivery-tokens/[id]/revoke/route.ts',
    'app/api/studio/projects/[key]/delivery-tokens/route.ts',
    'app/api/studio/projects/[key]/outbox/resync/route.ts',
    'app/api/studio/projects/[key]/outbox/route.ts',
    'app/api/studio/projects/[key]/restore/route.ts',
    'app/api/studio/projects/[key]/route.ts',
    'app/api/studio/projects/[key]/webhook/route.ts',
    'app/api/studio/projects/[key]/webhook/test/route.ts',
    'app/api/studio/projects/route.ts',
    'app/api/studio/releases/[id]/diff/[other]/route.ts',
    'app/api/studio/releases/[id]/restore-to-draft/route.ts',
    'app/api/studio/releases/[id]/route.ts',
    'app/api/studio/releases/route.ts',
    'app/api/studio/review/route.ts',
    'app/api/studio/session/csrf/route.ts',
    'app/api/studio/tokens/[scope]/import/route.ts',
    'app/api/studio/tokens/route.ts',
    'app/api/studio/tokens/shared/import/route.ts',
    'app/preview/route.ts',
  ]);
  assert.equal(r.counts.wrapped, 27);
  assert.equal(r.counts.allowlisted, 6);
  assert.equal(r.counts.failed, 0);
});

test('check-routes real app tree fails without the health allowlist entry', () => {
  const allowlist = ROUTE_ALLOWLIST.filter((entry) => entry.path !== 'app/api/health/route.ts');
  const r = checkRoutes({ studioRoot, allowlist });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((error) => error.includes('app/api/health/route.ts')), r.errors.join('\n'));
});

test('check-routes ROUTE_ALLOWLIST constant', () => {
  assert.deepEqual(
    ROUTE_ALLOWLIST.map(({ path, methods }) => ({ path, methods: [...methods] })),
    [
      { path: 'app/api/auth/[...nextauth]/route.ts', methods: ['GET', 'POST'] },
      { path: 'app/api/health/route.ts', methods: ['GET'] },
      { path: 'app/api/studio/session/csrf/route.ts', methods: ['GET', 'POST'] },
      { path: 'app/api/cron/housekeeping/route.ts', methods: ['GET'] },
      { path: 'app/api/delivery/v1/[project]/[channel]/route.ts', methods: ['GET'] },
      { path: 'app/preview/route.ts', methods: ['GET'] },
    ],
  );
  for (const entry of ROUTE_ALLOWLIST) {
    assert.ok(entry.reason);
    assert.equal(Object.isFrozen(entry), true);
    assert.equal(Object.isFrozen(entry.methods), true);
  }
  assert.equal(Object.isFrozen(ROUTE_ALLOWLIST), true);
});

test('check-routes cron housekeeping route passes with its entry and fails without it', () => {
  const cron = 'app/api/cron/housekeeping/route.ts';
  const withEntry = checkRoutes({ studioRoot, allowlist: ROUTE_ALLOWLIST });
  assert.equal(withEntry.ok, true, withEntry.errors.join('\n'));
  const without = checkRoutes({ studioRoot, allowlist: ROUTE_ALLOWLIST.filter((e) => e.path !== cron) });
  assert.equal(without.ok, false);
  assert.ok(without.errors.some((m) => m.includes(cron)), without.errors.join('\n'));
});

test('check-routes CLI exit 0 from tmp cwd', () => {
  const r = spawnSync(process.execPath, [checkRoutesScript], { cwd: tmpdir(), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines[0], countsStdoutLine);
  const sa = checkServerActions({ studioRoot });
  assert.equal(lines[1], `actions: ${sa.counts.actions} files-scanned: ${sa.scanned.length}`);
});

test('check-server-actions CLI files-scanned matches scanned', () => {
  const tmpStudio = mkdtempSync(join(tmpdir(), 'chk-sa-cli-'));
  roots.push(tmpStudio);
  w(tmpStudio, 'src/server/http/define-action.ts', DASTUB);
  w(tmpStudio, 'src/server/http/define-route.ts', DR);
  w(tmpStudio, 'app/api/auth/[...nextauth]/route.ts', 'export async function GET(){} export async function POST(){}');
  w(tmpStudio, 'app/api/health/route.ts', 'export async function GET(){}');
  w(tmpStudio, 'app/api/studio/session/csrf/route.ts', 'export async function GET(){} export async function POST(){}');
  w(tmpStudio, 'app/api/cron/housekeeping/route.ts', 'export async function GET(){}');
  w(tmpStudio, 'app/api/delivery/v1/[project]/[channel]/route.ts', 'export async function GET(){}');
  w(tmpStudio, 'app/preview/route.ts', 'export function GET(){}');
  w(tmpStudio, 'src/a.ts', AF('export const a = defineAction(cfg);'));
  const sa = checkServerActions({ studioRoot: tmpStudio });
  const script = join(tmpStudio, 'scripts', 'check-routes.mjs');
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(checkRoutesScript, script);
  const req = createRequire(checkRoutesScript);
  let dir = dirname(req.resolve('typescript/package.json'));
  let nodeModulesDir;
  for (;;) {
    if (basename(dir) === 'node_modules' && existsSync(join(dir, 'typescript', 'package.json'))) {
      nodeModulesDir = dir;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) throw new Error('typescript package.json not found');
    dir = parent;
  }
  symlinkSync(nodeModulesDir, join(tmpStudio, 'node_modules'));
  const r = spawnSync(process.execPath, [script], { cwd: tmpStudio, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const outLines = r.stdout.trim().split('\n');
  assert.equal(outLines[1], `actions: ${sa.counts.actions} files-scanned: ${sa.scanned.length}`);
});

const cliFailRoots = [];

test('check-routes CLI exit 1 on tmp studio', () => {
  const tmpStudio = mkdtempSync(join(tmpdir(), 'chk-routes-cli-'));
  cliFailRoots.push(tmpStudio);
  mkdirSync(join(tmpStudio, 'scripts'), { recursive: true });
  mkdirSync(join(tmpStudio, 'app', 'x'), { recursive: true });
  copyFileSync(checkRoutesScript, join(tmpStudio, 'scripts', 'check-routes.mjs'));
  writeFileSync(join(tmpStudio, 'app', 'x', 'route.ts'), 'export async function GET(){}');
  mkdirSync(join(tmpStudio, 'src', 'server', 'http'), { recursive: true });
  writeFileSync(join(tmpStudio, 'src', 'bad-action.ts'), "'use server';\nexport async function x(){}");
  writeFileSync(join(tmpStudio, 'src', 'server', 'http', 'define-action.ts'), DASTUB);
  const req = createRequire(new URL('../scripts/check-routes.mjs', import.meta.url));
  let dir = dirname(req.resolve('typescript/package.json'));
  let nodeModulesDir;
  for (;;) {
    if (basename(dir) === 'node_modules' && existsSync(join(dir, 'typescript', 'package.json'))) {
      nodeModulesDir = dir;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error('could not find node_modules with typescript for CLI exit 1 test');
    }
    dir = parent;
  }
  symlinkSync(nodeModulesDir, join(tmpStudio, 'node_modules'));
  const r = spawnSync(process.execPath, [join(tmpStudio, 'scripts', 'check-routes.mjs')], {
    cwd: tmpdir(),
    encoding: 'utf8',
  });
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes('allowlist file does not exist app/api/auth/[...nextauth]/route.ts'));
  assert.ok(r.stderr.includes('app/x/route.ts: unwrapped method export GET'));
  assert.ok(r.stderr.includes('src/bad-action.ts: unwrapped server action export x'));
  assert.equal(r.stdout.trim(), '');
});

after(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
  for (const d of cliFailRoots) rmSync(d, { recursive: true, force: true });
});