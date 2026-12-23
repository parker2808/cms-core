// Counts the test names a studio test file declares with `test` from node:test. Uses the TypeScript
// compiler AST: comments, strings, template text and regexes never count; unclear input is ignored or an error.
import ts from 'typescript';

const K = ts.SyntaxKind;
const DECL_KINDS = new Set([
  K.VariableDeclaration, K.Parameter, K.FunctionDeclaration, K.FunctionExpression, K.ClassDeclaration,
  K.ClassExpression, K.BindingElement, K.ImportClause, K.ImportSpecifier, K.NamespaceImport,
  K.ImportEqualsDeclaration, K.EnumDeclaration, K.ModuleDeclaration, K.TypeAliasDeclaration, K.InterfaceDeclaration,
]);

const bare = (n) => (n && (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)) ? bare(n.expression) : n);
const isTest = (n) => n?.kind === K.Identifier && n.text === 'test';
const isTestCall = (n) => n?.kind === K.CallExpression && isTest(n.expression);
const isConst = (s) => s.kind === K.VariableStatement && (s.declarationList.flags & ts.NodeFlags.Const) !== 0;
const isTestStatement = (s) =>
  s.kind === K.ExpressionStatement &&
  (isTestCall(s.expression) || (s.expression.kind === K.AwaitExpression && isTestCall(s.expression.expression)));

// Only `import { test }` or `import test` from 'node:test', never aliased or type-only.
function allowedImport(decl) {
  if (decl.kind === K.ImportSpecifier) {
    const clause = decl.parent.parent;
    return !decl.propertyName && !decl.isTypeOnly && !clause.isTypeOnly && clause.parent.moduleSpecifier.text === 'node:test';
  }
  if (decl.kind === K.ImportClause) {
    return !decl.isTypeOnly && decl.parent.moduleSpecifier.text === 'node:test';
  }
  return false;
}

// Loop body: only const, nested for...of or test statements; no for await, no [].
function loopOk(f) {
  const e = bare(f.expression);
  const empty = e.kind === K.ArrayLiteralExpression && e.elements.length === 0;
  const body = f.statement;
  return !f.awaitModifier && !empty && (body.kind === K.ForOfStatement ||
    (body.kind === K.Block && body.statements.every((s) => isConst(s) || s.kind === K.ForOfStatement || isTestStatement(s))));
}

// Statement is top level, or directly in a block that is the body of an ok loop.
function placed(node) {
  const p = node.parent;
  if (p.kind === K.SourceFile) return true;
  if (p.kind === K.ForOfStatement) return node.kind === K.ForOfStatement && p.statement === node && loopOk(p) && placed(p);
  if (p.kind !== K.Block || p.parent.kind !== K.ForOfStatement) return false;
  const f = p.parent;
  return f.statement === p && loopOk(f) && placed(f);
}

// Options: exactly one property, `timeout` (plain or shorthand).
function timeoutOnly(o) {
  if (o.kind !== K.ObjectLiteralExpression || o.properties.length !== 1) return false;
  const p = o.properties[0];
  return (p.kind === K.PropertyAssignment || p.kind === K.ShorthandPropertyAssignment) && p.name.text === 'timeout';
}

// Unconditional .skip( or .todo( on the first parameter excludes the test; under if, a loop,
// a ternary or a logical expression it still counts. Walks bare blocks, try and finally (not
// catch). Wrappers, void, await, comma operands and t['skip'] count as the same call.
function callbackOk(fn) {
  const first = fn.parameters[0]?.name;
  if (first?.kind !== K.Identifier) return true;
  const skip = (x) => {
    const e = bare(x);
    if (e?.kind === K.AwaitExpression || e?.kind === K.VoidExpression) return skip(e.expression);
    if (e?.kind === K.BinaryExpression && e.operatorToken.kind === K.CommaToken) return skip(e.left) || skip(e.right);
    const c = e?.kind === K.CallExpression ? bare(e.expression) : undefined;
    const name = c?.kind === K.PropertyAccessExpression ? c.name.text
      : c?.kind === K.ElementAccessExpression && ts.isStringLiteralLike(c.argumentExpression) ? c.argumentExpression.text : undefined;
    return ['skip', 'todo'].includes(name) && isNamed(bare(c.expression), first.text);
  };
  const reaches = (stmts) => stmts.some((s) => skip(s.kind === K.ExpressionStatement || s.kind === K.ReturnStatement ? s.expression : s) ||
    (s.kind === K.Block && reaches(s.statements)) ||
    (s.kind === K.TryStatement && (reaches(s.tryBlock.statements) || (s.finallyBlock !== undefined && reaches(s.finallyBlock.statements)))));
  return fn.body.kind === K.Block ? !reaches(fn.body.statements) : !skip(fn.body);
}
const isNamed = (n, text) => n.kind === K.Identifier && n.text === text;

// Name as a literal (cooked) or template (raw text between the backticks).
// An identifier counts only with exactly one earlier `const id = <template>` in its block.
function nameOf(arg, stmt, sf) {
  if (arg.kind === K.StringLiteral || arg.kind === K.NoSubstitutionTemplateLiteral) return { literal: arg.text };
  if (arg.kind === K.TemplateExpression) return { template: sf.text.slice(arg.getStart(sf) + 1, arg.end - 1) };
  if (arg.kind !== K.Identifier) return null;
  const stmts = stmt.parent.statements;
  const decls = stmts.slice(0, stmts.indexOf(stmt)).filter(isConst).flatMap((s) => s.declarationList.declarations)
    .filter((d) => isNamed(d.name, arg.text));
  const init = decls.length === 1 ? decls[0].initializer : undefined;
  const isTemplate = init?.kind === K.NoSubstitutionTemplateLiteral || init?.kind === K.TemplateExpression;
  return isTemplate ? nameOf(init, stmt, sf) : null;
}

export function testNames(file, text) {
  const out = { error: null, literals: [], templates: [] };
  if (!/\.(ts|mjs)$/.test(file)) return { ...out, error: `${file}: unsupported extension` };
  const t = ts.transpileModule(text, { fileName: file, reportDiagnostics: true });
  if (t.diagnostics?.length) return { ...out, error: `${file}: ${ts.flattenDiagnosticMessageText(t.diagnostics[0].messageText, '\n')}` };
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  let imported = false;
  let error = null;
  const calls = [];
  const visit = (n) => {
    if (isTest(n) && DECL_KINDS.has(n.parent.kind) && n.parent.name === n) {
      if (allowedImport(n.parent)) imported = true;
      else error ??= `${file}: test is declared, shadowed or not from node:test`;
    }
    if (n.kind === K.CallExpression && isTest(n.expression)) calls.push(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (error) return { ...out, error };
  if (!imported) return { ...out, error: `${file}: test is not imported from node:test` };
  for (const call of calls) {
    const top = call.parent.kind === K.AwaitExpression ? call.parent : call;
    const stmt = top.parent;
    if (stmt.kind !== K.ExpressionStatement || stmt.expression !== top || !placed(stmt)) continue;
    const args = call.arguments;
    if (args.length < 2 || args.length > 3) continue;
    const fn = args[args.length - 1];
    if ((fn.kind !== K.ArrowFunction && fn.kind !== K.FunctionExpression) || fn.asteriskToken) continue;
    if (args.length === 3 && !timeoutOnly(args[1])) continue;
    if (!callbackOk(fn)) continue;
    const name = nameOf(args[0], stmt, sf);
    if (name?.literal !== undefined) out.literals.push(name.literal);
    else if (name?.template !== undefined) out.templates.push(name.template);
  }
  return out;
}
