import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from 'typescript';

export const ROUTE_ALLOWLIST = Object.freeze([
  Object.freeze({
    path: 'app/api/auth/[...nextauth]/route.ts',
    methods: Object.freeze(['GET', 'POST']),
    reason:
      'Auth.js has its own CSRF (P2-R44) and serves unauthenticated sign-in and callbacks while defineRoute returns 401 before the handler when there is no session',
  }),
  Object.freeze({
    path: 'app/api/health/route.ts',
    methods: Object.freeze(['GET']),
    reason:
      'P10-R21 GET /api/health is public and read-only: no login, no cookie or input read, fixed literal bodies, cache-control no-store; it does not use defineRoute',
  }),
  Object.freeze({
    path: 'app/api/studio/session/csrf/route.ts',
    methods: Object.freeze(['GET', 'POST']),
    reason:
      'defineRoute checks Origin and CSRF on writes before the handler so POST refresh after CSRF_INVALID would be blocked; buildCsrfIssueResponse calls checkStudioCsrfRouteOrigin; defineRoute returns its own 401 without a session so the route could not append or clear set-cookie',
  }),
  Object.freeze({
    path: 'app/api/cron/housekeeping/route.ts',
    methods: Object.freeze(['GET']),
    reason:
      'P2-R64: Vercel Cron authenticates with CRON_SECRET, not a session; not behind defineRoute',
  }),
  Object.freeze({
    path: 'app/api/delivery/v1/[project]/[channel]/route.ts',
    methods: Object.freeze(['GET']),
    reason:
      'S6 P6 (design section 4): a project server reads with a per-project bearer read token; no cookie, session or CSRF is read, no CORS header is sent, and only GET is exported; not behind defineRoute',
  }),
  Object.freeze({
    path: 'app/preview/route.ts',
    methods: Object.freeze(['GET']),
    reason:
      'S5 V1 (P8-R17, P8-R18): the frame shell returns fixed HTML with no data, no session read, no cookie and no write, so there is nothing for defineRoute to authorize; the frame is sandboxed and its headers are in next.config.ts',
  }),
]);

const REXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mts', 'cts', 'mjs', 'cjs']);
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const ALLOW = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const CFG = new Set(['runtime', 'dynamic', 'maxDuration', 'revalidate', 'preferredRegion', 'dynamicParams', 'fetchCache']);
const REAL_PART = join('src', 'server', 'http', 'define-route.ts');
const ACTION_PART = join('src', 'server', 'http', 'define-action.ts');

function discover(root) {
  const files = [];
  const errors = [];
  const walk = (d) => {
    let es;
    try { es = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      const rel = relative(root, p).split(sep).join('/');
      if (e.isSymbolicLink()) { errors.push(`symlink not allowed under app/ ${rel}`); continue; }
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        const i = e.name.indexOf('.');
        if (i > 0 && e.name.slice(0, i) === 'route' && REXT.has(e.name.slice(i + 1))) files.push(rel);
      }
    }
  };
  walk(join(root, 'app'));
  return { files: files.sort(), errors };
}

function pathOutsideApp(path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.startsWith('/')) return true;
  if (!path.startsWith('app/')) return true;
  return path.split('/').some((s) => !s || s === '.' || s === '..');
}

function entryInvalid(entry) {
  if (!entry || typeof entry !== 'object') return '(no path)';
  const path = entry.path;
  if (typeof path !== 'string' || !path) return '(no path)';
  if (!Array.isArray(entry.methods) || !entry.methods.length) return path;
  const m = new Set();
  for (const x of entry.methods) {
    if (typeof x !== 'string' || !ALLOW.has(x) || m.has(x)) return path;
    m.add(x);
  }
  if (typeof entry.reason !== 'string' || !entry.reason) return path;
  return null;
}

function bindName(n) {
  if (ts.isIdentifier(n)) return n.text;
  return null;
}

function realTarget(from, spec, root, targetPart = REAL_PART) {
  if (typeof spec !== 'string' || /\.m?js$/.test(spec)) return false;
  let t = spec.startsWith('@/') ? join(root, 'src', spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null;
  if (!t) return false;
  if (!t.endsWith('.ts')) t += '.ts';
  return resolve(t) === resolve(root, targetPart);
}

function unwrap(n) {
  while (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isTypeAssertionExpression(n)) n = n.expression;
  return n;
}

function unwrapAction(n) {
  while (
    ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isTypeAssertionExpression(n)
    || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n)
  ) n = n.expression;
  return n;
}

const CJS_MSG = 'commonjs export is not allowed in server action files';
const MULTI_MSG = 'multi-declarator export is not allowed in server action files';

const ASSIGN_KINDS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

function isModuleExportsRoot(n) {
  n = unwrapAction(n);
  if (ts.isIdentifier(n)) return n.text === 'module' || n.text === 'exports';
  if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) return isModuleExportsRoot(n.expression);
  return false;
}

function visitCjsDestructLeaf(node, onHit) {
  node = unwrapAction(node);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) visitCjsTarget(node.left, onHit);
  else visitCjsTarget(node, onHit);
}

function visitCjsTarget(node, onHit) {
  node = unwrapAction(node);
  if (isModuleExportsRoot(node)) { onHit(); return; }
  if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) visitCjsDestructLeaf(prop.initializer, onHit);
      else if (ts.isShorthandPropertyAssignment(prop)) visitCjsTarget(prop.name, onHit);
      else if (ts.isSpreadAssignment(prop)) visitCjsTarget(prop.expression, onHit);
    }
  } else if (ts.isArrayLiteralExpression(node)) {
    for (const el of node.elements) {
      if (ts.isSpreadElement(el)) visitCjsTarget(el.expression, onHit);
      else visitCjsDestructLeaf(el, onHit);
    }
  } else if (ts.isObjectBindingPattern(node)) {
    for (const el of node.elements) {
      if (ts.isOmittedExpression(el)) continue;
      if (el.dotDotDotToken) visitCjsTarget(el.name, onHit);
      else {
        if (ts.isObjectBindingPattern(el.name) || ts.isArrayBindingPattern(el.name)) visitCjsTarget(el.name, onHit);
        else visitCjsDestructLeaf(el.propertyName ?? el.name, onHit);
        if (el.initializer) visitCjsDestructLeaf(el.initializer, onHit);
      }
    }
  } else if (ts.isArrayBindingPattern(node)) {
    for (const el of node.elements) {
      if (ts.isOmittedExpression(el)) continue;
      if (el.dotDotDotToken) visitCjsTarget(el.name, onHit);
      else visitCjsDestructLeaf(el.name, onHit);
      if (el.initializer) visitCjsDestructLeaf(el.initializer, onHit);
    }
  }
}

function walkCjsWrites(rootNode, addForNode) {
  const seen = new Set();
  const hit = (node) => {
    if (seen.has(node)) return;
    seen.add(node);
    addForNode(node);
  };
  const walk = (node) => {
    if (ts.isBinaryExpression(node) && ASSIGN_KINDS.has(node.operatorToken.kind)) {
      visitCjsTarget(node.left, () => hit(node));
    }
    if (ts.isCallExpression(node)) {
      const f = unwrapAction(node.expression);
      if (ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === 'Object' && f.name.text === 'assign') {
        const a0 = node.arguments[0];
        if (a0 && isModuleExportsRoot(a0)) hit(node);
      }
    }
    if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      const init = node.initializer;
      if (ts.isVariableDeclarationList(init)) {
        for (const d of init.declarations) visitCjsTarget(d.name, () => hit(node));
      } else if (init) visitCjsTarget(init, () => hit(node));
    }
    ts.forEachChild(node, walk);
  };
  walk(rootNode);
}

function lit(n) {
  if (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n) || ts.isParenthesizedExpression(n)) return false;
  return ts.isStringLiteral(n) || ts.isNumericLiteral(n) || n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword || n.kind === ts.SyntaxKind.NullKeyword
    || (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(n.operand));
}

function drCall(n, b, strict = false) {
  n = unwrap(n);
  if (!ts.isCallExpression(n) || (strict && n.questionDotToken)) return false;
  const f = unwrap(n.expression);
  if (ts.isPropertyAccessExpression(f) && (f.name.text === 'call' || f.name.text === 'apply')) return false;
  return ts.isIdentifier(f) && b.has(f.text);
}

function prologueStrings(stmts) {
  const out = [];
  for (const s of stmts) {
    if (ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)) out.push(s.expression.text);
    else break;
  }
  return out;
}

function discoverActionFiles(studioRoot) {
  const root = resolve(studioRoot);
  const files = [];
  const errors = [];
  const walk = (dir) => {
    let es;
    try { es = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of es) {
      if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
      const abs = join(dir, ent.name);
      const rel = relative(root, abs).split(sep).join('/');
      if (rel === 'src/generated') continue;
      if (ent.isSymbolicLink()) {
        if (!rel.startsWith('app/')) errors.push(`${rel}: symlink not allowed in server action scan ${rel}`);
        continue;
      }
      if (ent.isDirectory()) {
        if (dir === root && (ent.name === 'test' || ent.name === 'scripts')) continue;
        walk(abs);
      } else if (ent.isFile()) {
        const i = ent.name.lastIndexOf('.');
        if (i > 0 && REXT.has(ent.name.slice(i + 1))) files.push(rel);
      }
    }
  };
  walk(root);
  return { files: files.sort(), errors };
}

function checkActionFile(rel, src, abs, root) {
  const sk = rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(abs, src, ts.ScriptTarget.Latest, true, sk);
  const err = (tag, msg) => `${rel}: ${msg} ${tag}`;
  if (sf.parseDiagnostics?.length) return { errors: [err('*', 'parse error')], actionFile: false, actionCount: 0 };
  const E = [];
  const add = (tag, msg) => E.push(err(tag, msg));
  const walkFnLevel = (node) => {
    if (ts.isFunctionLike(node) && node.body) {
      const body = ts.isBlock(node.body) ? node.body.statements : null;
      if (body && prologueStrings(body).includes('use server')) add('fn', 'function-level use server directive is not allowed');
    }
    ts.forEachChild(node, walkFnLevel);
  };
  walkFnLevel(sf);
  const fileLevel = prologueStrings(sf.statements).includes('use server');
  if (!fileLevel) return { errors: E, actionFile: false, actionCount: 0 };
  const walkEval = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'eval') add('eval', 'eval is not allowed in server action files');
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Function') add('Function', 'eval is not allowed in server action files');
    ts.forEachChild(node, walkEval);
  };
  walkEval(sf);

  let valDa = false, typeDa = false, nsDa = false, localDa = false;
  const bind = new Set();
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier)) {
      const ok = realTarget(abs, s.moduleSpecifier.text, root, ACTION_PART);
      if (s.importClause?.namedBindings && ts.isNamespaceImport(s.importClause.namedBindings) && ok) nsDa = true;
      if (s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings)) {
        const clauseType = s.importClause.isTypeOnly;
        for (const el of s.importClause.namedBindings.elements) {
          if ((el.propertyName ?? el.name).text !== 'defineAction') continue;
          if (el.isTypeOnly || clauseType) typeDa = true;
          else if (ok) { valDa = true; bind.add(el.name.text); }
          else add(el.name.text, 'defineAction must be imported from src/server/http/define-action.ts');
        }
      }
    }
    if (ts.isFunctionDeclaration(s) && s.name?.text === 'defineAction') localDa = true;
    if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === 'defineAction') localDa = true;
      }
    }
  }
  if (typeDa && !valDa) add('defineAction', 'defineAction must be imported from src/server/http/define-action.ts');
  if (nsDa) add('defineAction', 'defineAction must be imported from src/server/http/define-action.ts');
  if (localDa && valDa) add('defineAction', 'defineAction must be imported from src/server/http/define-action.ts');

  walkCjsWrites(sf, () => add('*', CJS_MSG));

  const addUnwrapped = (name) => add(name ?? '*', 'unwrapped server action export');

  let actionCount = 0;
  for (const s of sf.statements) {
    if (ts.isExportAssignment(s)) {
      if (s.isExportEquals) add('*', CJS_MSG);
      else addUnwrapped('default');
      continue;
    }
    if (ts.isExportDeclaration(s)) {
      if (s.moduleSpecifier) { addUnwrapped('*'); continue; }
      if (s.exportClause && ts.isNamedExports(s.exportClause)) {
        if (!s.exportClause.elements.length) continue;
        const allType = s.isTypeOnly || s.exportClause.elements.every((el) => el.isTypeOnly);
        if (allType) continue;
        for (const el of s.exportClause.elements) {
          if (!el.isTypeOnly) addUnwrapped(el.name.text);
        }
      }
      continue;
    }
    if (!isExported(s)) continue;
    if (ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s)) continue;
    if (ts.isVariableStatement(s)) {
      const isConst = (s.declarationList.flags & ts.NodeFlags.Const) !== 0;
      if (s.declarationList.declarations.length > 1) {
        add('*', MULTI_MSG);
        continue;
      }
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) { addUnwrapped('?'); continue; }
        const init = d.initializer;
        if (!isConst || !init) { addUnwrapped(d.name.text); continue; }
        if (ts.isParenthesizedExpression(init) || ts.isAsExpression(init) || ts.isSatisfiesExpression(init)
          || ts.isConditionalExpression(init) || ts.isElementAccessExpression(init)) {
          addUnwrapped(d.name.text);
          continue;
        }
        if (ts.isCallExpression(init) && init.questionDotToken) {
          add(d.name.text, 'defineAction takes exactly one argument');
          continue;
        }
        const callExpr = ts.isCallExpression(init) ? init : null;
        if (callExpr) {
          const f = unwrap(callExpr.expression);
          if (ts.isPropertyAccessExpression(f) && (f.name.text === 'call' || f.name.text === 'apply') && ts.isIdentifier(f.expression) && bind.has(f.expression.text)) {
            add(d.name.text, 'defineAction takes exactly one argument');
            continue;
          }
        }
        if (drCall(init, bind, true)) {
          const args = init.arguments ?? [];
          if (args.length !== 1 || args.some((a) => a.kind === ts.SyntaxKind.SpreadElement)) add(d.name.text, 'defineAction takes exactly one argument');
          else actionCount++;
          continue;
        }
        if (callExpr && ts.isIdentifier(unwrap(callExpr.expression)) && bind.has(unwrap(callExpr.expression).text)) {
          add(d.name.text, 'defineAction takes exactly one argument');
          continue;
        }
        addUnwrapped(d.name.text);
      }
      continue;
    }
    if (ts.isFunctionDeclaration(s)) {
      addUnwrapped(s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : (s.name?.text ?? '?'));
      continue;
    }
    if (ts.isClassDeclaration(s)) {
      addUnwrapped(s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : (s.name?.text ?? '?'));
      continue;
    }
    if (ts.isEnumDeclaration(s)) { addUnwrapped(s.name.text); continue; }
    if (ts.isModuleDeclaration(s)) { addUnwrapped(s.name.text); continue; }
    if (ts.isImportEqualsDeclaration(s)) {
      addUnwrapped(s.name?.text ?? '?');
      continue;
    }
    addUnwrapped(s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) ? 'declare' : (s.name?.text ?? '*'));
  }

  if (!actionCount) add('*', 'no action export');
  return { errors: E, actionFile: true, actionCount };
}

function drInline(n, b) {
  n = unwrap(n);
  return drCall(n, b) || (ts.isPropertyAccessExpression(n) && drCall(n.expression, b));
}

function memberOf(n, id) {
  n = unwrap(n);
  if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === id) return n.name.text;
  if (ts.isElementAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === id) return '';
  return null;
}

function constInfo(sf, name, bind, valDr) {
  let isC = false, dr = false;
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || d.name.text !== name) continue;
      isC = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;
      dr = !!(d.initializer && drCall(d.initializer, bind) && valDr);
    }
  }
  return { isC, dr };
}

function isExported(st) {
  return st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function allowDestructure(pat, add, collected, isConst) {
  for (const el of pat.elements) {
    if (el.dotDotDotToken) { add('...', 'disallowed export'); continue; }
    if (!ts.isBindingElement(el)) continue;
    const bn = bindName(el.name);
    if (!bn) { add('?', 'disallowed export'); continue; }
    if (ALLOW.has(bn)) {
      if (!isConst) { add(bn, 'method export not const'); collected.add(bn); }
      else collected.add(bn);
    } else add(bn, 'disallowed export');
  }
}

function checkFile(rel, src, abs, root, allowlistMode = false) {
  const sf = ts.createSourceFile(abs, src, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const err = (exp, msg) => `${rel}: ${msg} ${exp}`;
  if (sf.parseDiagnostics?.length) return { errors: [err('*', 'parse error')], methods: new Set() };
  const E = [];
  const add = (a, b) => E.push(err(a, b));
  let valDr = false, typeDr = false, nsDr = false, localDr = false;
  const bind = new Set();
  let wrap = null, wrapOk = false, wrapConst = false;
  const exportedMethods = new Set();
  const collected = new Set();

  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier)) {
      const ok = realTarget(abs, s.moduleSpecifier.text, root);
      if (s.importClause?.namedBindings && ts.isNamespaceImport(s.importClause.namedBindings) && ok) nsDr = true;
      if (s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings)) {
        const clauseType = s.importClause.isTypeOnly;
        for (const el of s.importClause.namedBindings.elements) {
          if ((el.propertyName ?? el.name).text !== 'defineRoute') continue;
          if (el.isTypeOnly || clauseType) typeDr = true;
          else if (ok) { valDr = true; bind.add(el.name.text); }
        }
      }
    }
    if (ts.isFunctionDeclaration(s) && s.name?.text === 'defineRoute') localDr = true;
    if (ts.isVariableStatement(s)) {
      const isC = (s.declarationList.flags & ts.NodeFlags.Const) !== 0;
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        const init = unwrap(d.initializer);
        if (!ts.isCallExpression(init)) continue;
        const fn = unwrap(init.expression);
        if (!ts.isIdentifier(fn)) continue;
        if (drCall(d.initializer, bind) && valDr) { wrap = d.name.text; wrapOk = true; wrapConst = isC; }
        else if (fn.text === 'defineRoute' || bind.has(fn.text)) { wrap = d.name.text; wrapOk = false; wrapConst = isC; }
      }
    }
  }

  let methods = 0;
  for (const s of sf.statements) {
    if (ts.isExportAssignment(s)) {
      if (ts.isClassExpression(s.expression)) add('default', 'export default not allowed');
      else add('default', 'export default not allowed');
      continue;
    }
    if (ts.isExportDeclaration(s)) {
      if (s.moduleSpecifier && s.exportClause && ts.isNamespaceExport(s.exportClause)) {
        add('*', 'export star not allowed'); continue;
      }
      if (s.moduleSpecifier && !s.exportClause) { add('*', 'export star not allowed'); continue; }
      if (s.moduleSpecifier) {
        const ty = s.isTypeOnly || (s.exportClause && ts.isNamedExports(s.exportClause) && s.exportClause.elements.every((e) => e.isTypeOnly));
        add('*', ty ? 'export type re-export not allowed' : 're-export from module not allowed');
        continue;
      }
      if (s.exportClause && ts.isNamedExports(s.exportClause) && !s.isTypeOnly && !s.exportClause.elements.every((e) => e.isTypeOnly)) {
        for (const el of s.exportClause.elements) if (!el.isTypeOnly) add(el.name.text, 'disallowed export');
      }
    }
    if (ts.isImportEqualsDeclaration(s) && isExported(s)) add(s.name.text, 'export import not allowed');
    if (ts.isClassDeclaration(s) && isExported(s)) {
      if (s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) add('default', 'export default not allowed');
      else add(s.name?.text ?? '?', 'disallowed export');
    }
    if (ts.isEnumDeclaration(s) && isExported(s)) add(s.name.text, 'export enum not allowed');
    if (ts.isModuleDeclaration(s) && isExported(s)) add(s.name.text, 'export namespace not allowed');
    if (isExported(s) && s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) add('declare', 'export declare not allowed');
    if (isExported(s) && ts.isTypeAliasDeclaration(s)) continue;
    if (isExported(s) && ts.isInterfaceDeclaration(s)) continue;
    if (isExported(s) && ts.isVariableStatement(s)) {
      const isConst = (s.declarationList.flags & ts.NodeFlags.Const) !== 0;
      for (const d of s.declarationList.declarations) {
        if (ts.isObjectBindingPattern(d.name)) {
          if (allowlistMode) allowDestructure(d.name, add, collected, isConst);
          else add(`{ ${d.name.elements.map((e) => (e.propertyName ?? e.name).text).join(', ')} }`, 'destructured export not allowed');
          continue;
        }
        if (!ts.isIdentifier(d.name)) { add('?', 'disallowed export'); continue; }
        const n = d.name.text;
        if (!allowlistMode && d.initializer && drCall(d.initializer, bind)) { add(n, 'route object exported'); continue; }
        if (METHODS.has(n)) {
          methods++;
          if (!isConst) { add(n, 'method export not const'); if (allowlistMode && ALLOW.has(n)) collected.add(n); continue; }
          if (n === 'HEAD' || n === 'OPTIONS') { add(n, 'method not returned by defineRoute'); continue; }
          if (allowlistMode && ALLOW.has(n)) { collected.add(n); continue; }
          if (d.initializer) {
            const u = unwrap(d.initializer);
            if (ts.isPropertyAccessExpression(u) && ts.isIdentifier(u.expression) && !wrap) {
              const ci = constInfo(sf, u.expression.text, bind, valDr);
              if (ci.isC) { wrap = u.expression.text; wrapConst = true; wrapOk = ci.dr; }
            }
          }
          if (d.initializer && ts.isParenthesizedExpression(d.initializer) && memberOf(d.initializer, wrap ?? '') !== null) { add(n, 'parenthesized export not allowed'); continue; }
          if (d.initializer && (ts.isAsExpression(d.initializer) || ts.isTypeAssertionExpression(d.initializer))) { add(n, 'as wrapper not allowed'); continue; }
          if (d.initializer && ts.isSatisfiesExpression(d.initializer)) { add(n, 'satisfies wrapper not allowed'); continue; }
          const m = d.initializer ? memberOf(d.initializer, wrap ?? '') : null;
          if (m === n && wrap && wrapOk && wrapConst) { exportedMethods.add(n); continue; }
          if (m === n && wrap && !wrapOk) continue;
          if (d.initializer && drInline(d.initializer, bind)) { exportedMethods.add(n); continue; }
          if (m === '') { add(n, 'element access export not allowed'); continue; }
          if (m && m !== n) { add(n, 'method mismatch'); continue; }
          add(n, 'unwrapped method export');
        } else if (CFG.has(n)) {
          if (!isConst || !d.initializer || !lit(d.initializer)) add(n, 'non-literal config export');
        } else add(n, 'disallowed export');
      }
    }
    if (isExported(s) && ts.isFunctionDeclaration(s)) {
      const isDef = s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      if (isDef) { add('default', 'export default not allowed'); continue; }
      const fn = s.name?.text ?? '';
      if (METHODS.has(fn)) {
        methods++;
        if (fn === 'HEAD' || fn === 'OPTIONS') { add(fn, 'method not returned by defineRoute'); continue; }
        if (allowlistMode && ALLOW.has(fn)) collected.add(fn);
        else add(fn, 'unwrapped method export');
      } else add(fn || '?', 'disallowed export');
    }
    if (isExported(s) && !ts.isVariableStatement(s) && !ts.isFunctionDeclaration(s) && !ts.isTypeAliasDeclaration(s) && !ts.isInterfaceDeclaration(s)
      && !ts.isEnumDeclaration(s) && !ts.isModuleDeclaration(s) && !ts.isClassDeclaration(s) && !ts.isImportEqualsDeclaration(s) && !ts.isExportDeclaration(s)) {
      if (!ts.isExportAssignment(s)) add('*', 'disallowed export');
    }
  }

  if (!allowlistMode) {
    if (typeDr && !valDr) add('defineRoute', 'type-only defineRoute import');
    if (nsDr) add('defineRoute', 'namespace import of define-route');
    if (localDr && valDr) add('defineRoute', 'duplicate local defineRoute');
    if (wrap && !wrapOk) add(wrap, 'defineRoute not imported from real module');
    if (wrap && !wrapConst) add(wrap, 'route object not const');
  }
  if (!(allowlistMode ? collected.size : methods) && !E.length) add('*', 'no method export');

  if (!allowlistMode) {
    const walk = (node) => {
      if (wrap && ts.isIdentifier(node) && node.text === wrap) {
        const p = node.parent;
        let ok = ts.isVariableDeclaration(p) && p.name === node;
        if (ts.isPropertyAccessExpression(p) && p.expression === node) {
          let cur = p.parent;
          while (cur && (ts.isAsExpression(cur) || ts.isParenthesizedExpression(cur) || ts.isSatisfiesExpression(cur))) cur = cur.parent;
          ok = ts.isVariableDeclaration(cur) && METHODS.has(p.name.text);
        }
        if (ts.isPropertyAccessExpression(p) && p.name === node) ok = true;
        if (ts.isPropertyAssignment(p) && p.name === node) ok = true;
        if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p)) ok = true;
        if (!ok) add(wrap, 'route object used outside export bindings');
      }
      if (exportedMethods.size && ts.isIdentifier(node) && exportedMethods.has(node.text)) {
        const p = node.parent;
        if (ts.isVariableDeclaration(p) && p.name === node) { /* ok */ }
        else if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.left === node) {
          add(node.text, 'route object used outside export bindings');
        }
      }
      if (wrap && ts.isTypeQueryNode(node) && ts.isIdentifier(node.exprName) && node.exprName.text === wrap) add(wrap, 'route object used outside export bindings');
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'eval') add('eval', 'eval is not allowed in route files');
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Function') add('Function', 'eval is not allowed in route files');
      if (wrap && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)
        && ts.isIdentifier(node.left.expression) && node.left.expression.text === wrap) add(node.left.name.text, 'route object used outside export bindings');
      if (wrap && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'assign'
        && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Object') {
        for (const a of node.arguments) if (ts.isIdentifier(a) && a.text === wrap) add(wrap, 'route object used outside export bindings');
      }
      ts.forEachChild(node, walk);
    };
    walk(sf);
  } else {
    const walk = (node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'eval') add('eval', 'eval is not allowed in route files');
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Function') add('Function', 'eval is not allowed in route files');
      ts.forEachChild(node, walk);
    };
    walk(sf);
  }
  return { errors: E, methods: allowlistMode ? collected : new Set() };
}

function fmtMethods(set) {
  const a = [...set].filter((m) => ALLOW.has(m)).sort();
  return a.length ? a.join(',') : '(none)';
}

export function checkRoutes({ studioRoot, allowlist = [] }) {
  const root = resolve(studioRoot);
  const { files: discovered, errors: discoverErrors } = discover(root);
  const errors = [...discoverErrors];
  const discSet = new Set(discovered);
  const allowByPath = new Map();
  const dupFirst = new Set();
  for (const entry of allowlist) {
    const inv = entryInvalid(entry);
    if (inv) { errors.push(`allowlist entry invalid ${inv}`); continue; }
    if (pathOutsideApp(entry.path)) { errors.push(`allowlist path outside app/ ${entry.path}`); continue; }
    let dupN = 0;
    for (const o of allowlist) {
      if (entryInvalid(o) || pathOutsideApp(o.path)) continue;
      if (o.path === entry.path) dupN++;
    }
    if (dupN > 1) {
      if (dupFirst.has(entry.path)) errors.push(`duplicate allowlist entry ${entry.path}`);
      else dupFirst.add(entry.path);
      continue;
    }
    const abs = join(root, entry.path);
    if (!existsSync(abs)) { errors.push(`allowlist file does not exist ${entry.path}`); continue; }
    if (!discSet.has(entry.path)) { errors.push(`allowlist path not discovered ${entry.path}`); continue; }
    allowByPath.set(entry.path, entry);
  }

  if (!discovered.length && !discoverErrors.length) errors.push('no route files discovered');

  let wrapped = 0, failed = 0, allowlisted = 0;
  for (const rel of discovered) {
    const src = readFileSync(join(root, rel), 'utf8');
    const entry = allowByPath.get(rel);
    const mode = !!entry;
    const { errors: fe, methods } = checkFile(rel, src, join(root, rel), root, mode);
    if (!mode) {
      if (!fe.length) wrapped++;
      else { failed++; errors.push(...fe); }
      continue;
    }
    errors.push(...fe);
    let mismatch = false;
    const decl = [...entry.methods].sort().join(',');
    const act = fmtMethods(methods);
    if (decl !== act) {
      errors.push(`allowlist method set mismatch ${rel} declared ${decl} actual ${act}`);
      mismatch = true;
    }
    if (fe.length || mismatch) { failed++; continue; }
    const norm = checkFile(rel, src, join(root, rel), root, false);
    if (!norm.errors.length) { errors.push(`stale allowlist entry ${rel}`); failed++; }
    else allowlisted++;
  }

  return {
    ok: !errors.length,
    errors,
    counts: { discovered: discovered.length, wrapped, failed, allowlisted },
    discovered,
  };
}

export function checkServerActions({ studioRoot }) {
  const root = resolve(studioRoot);
  const { files, errors: discoverErrors } = discoverActionFiles(root);
  const errors = [...discoverErrors];
  let actionFiles = 0;
  let actions = 0;
  const actionPaths = [];
  for (const rel of files) {
    const abs = join(root, rel);
    const src = readFileSync(abs, 'utf8');
    const { errors: fe, actionFile, actionCount } = checkActionFile(rel, src, abs, root);
    if (actionFile) { actionFiles++; actionPaths.push(rel); }
    actions += actionCount;
    errors.push(...fe);
  }
  return {
    ok: !errors.length,
    errors,
    counts: { actionFiles, actions },
    files: actionPaths.length ? actionPaths : undefined,
    scanned: files,
  };
}

function studioRootFromImportMeta(importMetaUrl) {
  return join(dirname(fileURLToPath(importMetaUrl)), '..');
}

function isCliMain(importMetaUrl) {
  if (!process.argv[1]) return false;
  const moduleHref = pathToFileURL(realpathSync(fileURLToPath(importMetaUrl))).href;
  const invokedHref = pathToFileURL(realpathSync(resolve(process.argv[1]))).href;
  return invokedHref === moduleHref;
}

if (isCliMain(import.meta.url)) {
  const studioRoot = studioRootFromImportMeta(import.meta.url);
  const routes = checkRoutes({ studioRoot, allowlist: ROUTE_ALLOWLIST });
  const actions = checkServerActions({ studioRoot });
  const errors = [...routes.errors, ...actions.errors];
  if (errors.length) {
    for (const error of errors) console.error(error);
    process.exitCode = 1;
  } else {
    const c = routes.counts;
    console.log(
      `discovered: ${c.discovered} wrapped: ${c.wrapped} allowlisted: ${c.allowlisted} failed: ${c.failed}`,
    );
    const a = actions.counts;
    console.log(`actions: ${a.actions} files-scanned: ${actions.scanned.length}`);
  }
}