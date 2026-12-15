import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import ts from 'typescript';

const REXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mts', 'cts', 'mjs', 'cjs']);
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const CFG = new Set(['runtime', 'dynamic', 'maxDuration', 'revalidate', 'preferredRegion', 'dynamicParams', 'fetchCache']);
const REAL_PART = join('src', 'server', 'http', 'define-route.ts');

function discover(root) {
  const out = [];
  const walk = (d) => {
    let es;
    try { es = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.isSymbolicLink()) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        walk(p);
      } else if (e.isFile()) {
        const i = e.name.indexOf('.');
        if (i > 0 && e.name.slice(0, i) === 'route' && REXT.has(e.name.slice(i + 1))) out.push(relative(root, p).split(sep).join('/'));
      }
    }
  };
  walk(join(root, 'app'));
  return out.sort();
}

function realTarget(from, spec, root) {
  if (typeof spec !== 'string' || /\.m?js$/.test(spec)) return false;
  let t = spec.startsWith('@/') ? join(root, 'src', spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null;
  if (!t) return false;
  if (!t.endsWith('.ts')) t += '.ts';
  return resolve(t) === resolve(root, REAL_PART);
}

function unwrap(n) {
  while (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isTypeAssertionExpression(n)) n = n.expression;
  return n;
}

function lit(n) {
  if (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n) || ts.isParenthesizedExpression(n)) return false;
  return ts.isStringLiteral(n) || ts.isNumericLiteral(n) || n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword || n.kind === ts.SyntaxKind.NullKeyword
    || (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(n.operand));
}

function drCall(n, b) {
  n = unwrap(n);
  if (!ts.isCallExpression(n)) return false;
  const f = unwrap(n.expression);
  if (ts.isPropertyAccessExpression(f) && (f.name.text === 'call' || f.name.text === 'apply')) return false;
  return ts.isIdentifier(f) && b.has(f.text);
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

function checkFile(rel, src, abs, root) {
  const sf = ts.createSourceFile(abs, src, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const err = (exp, msg) => `${rel}: ${msg} ${exp}`;
  if (sf.parseDiagnostics?.length) return [err('*', 'parse error')];
  const E = [];
  const add = (a, b) => E.push(err(a, b));
  let valDr = false, typeDr = false, nsDr = false, localDr = false;
  const bind = new Set();
  let wrap = null, wrapOk = false, wrapConst = false;
  const exportedMethods = new Set();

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
          add(`{ ${d.name.elements.map((e) => (e.propertyName ?? e.name).text).join(', ')} }`, 'destructured export not allowed');
          continue;
        }
        if (!ts.isIdentifier(d.name)) { add('?', 'disallowed export'); continue; }
        const n = d.name.text;
        if (d.initializer && drCall(d.initializer, bind)) { add(n, 'route object exported'); continue; }
        if (METHODS.has(n)) {
          methods++;
          if (!isConst) { add(n, 'method export not const'); continue; }
          if (n === 'HEAD' || n === 'OPTIONS') { add(n, 'method not returned by defineRoute'); continue; }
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
      if (METHODS.has(s.name?.text ?? '')) { methods++; add(s.name?.text ?? '?', 'unwrapped method export'); }
      else add(s.name?.text ?? '?', 'disallowed export');
    }
    if (isExported(s) && !ts.isVariableStatement(s) && !ts.isFunctionDeclaration(s) && !ts.isTypeAliasDeclaration(s) && !ts.isInterfaceDeclaration(s)
      && !ts.isEnumDeclaration(s) && !ts.isModuleDeclaration(s) && !ts.isClassDeclaration(s) && !ts.isImportEqualsDeclaration(s) && !ts.isExportDeclaration(s)) {
      if (!ts.isExportAssignment(s)) add('*', 'disallowed export');
    }
  }

  if (typeDr && !valDr) add('defineRoute', 'type-only defineRoute import');
  if (nsDr) add('defineRoute', 'namespace import of define-route');
  if (localDr && valDr) add('defineRoute', 'duplicate local defineRoute');
  if (wrap && !wrapOk) add(wrap, 'defineRoute not imported from real module');
  if (wrap && !wrapConst) add(wrap, 'route object not const');
  if (!methods && !E.length) add('*', 'no method export');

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
  return E;
}

export function checkRoutes({ studioRoot }) {
  const root = resolve(studioRoot);
  const discovered = discover(root);
  const errors = discovered.length ? [] : ['no route files discovered'];
  let wrapped = 0, failed = 0;
  for (const rel of discovered) {
    const fe = checkFile(rel, readFileSync(join(root, rel), 'utf8'), join(root, rel), root);
    if (!fe.length) wrapped++; else { failed++; errors.push(...fe); }
  }
  return { ok: !errors.length, errors, counts: { discovered: discovered.length, wrapped, failed }, discovered };
}