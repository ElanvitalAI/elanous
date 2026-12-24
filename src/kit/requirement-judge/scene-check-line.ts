import ts from 'typescript';
import { dirname, join, normalize } from 'node:path';
import type { SceneSourceAt } from './sim-evidence-scenes.js';

type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
const COMPARES = new Set([ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken]);
const ASSERTS = new Set(['equal', 'strictEqual', 'deepEqual', 'deepStrictEqual', 'notEqual', 'notStrictEqual', 'notDeepEqual', 'notDeepStrictEqual', 'ok', 'match', 'doesNotMatch', 'throws', 'rejects', 'doesNotThrow', 'doesNotReject']);
/** A list a failed check is written to. Any other list is ordinary collecting, not a verdict. */
const FAILURE_LIST = /fail|error|problem|wrong|miss|broken|bad|red/iu;
const has = (root: ts.Node, test: (n: ts.Node) => boolean): boolean => test(root) || !!ts.forEachChild(root, n => has(n, test) || undefined);
const parse = (path: string, text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** Named functions of one file that turn a wrong value into a failure: they decide on a value and throw or write a failure, or hand the value to such a function. */
function loudHelpers(sf: ts.SourceFile, known: ReadonlySet<string>): Map<string, Fn> {
  const all = new Map<string, Fn>(), twice = new Set<string>();
  const collect = (n: ts.Node): void => {
    const add = (name: string, fn: Fn) => { if (all.has(name)) twice.add(name); all.set(name, fn); };
    if (ts.isFunctionDeclaration(n) && n.name && n.body) add(n.name.text, n);
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) add(n.name.text, n.initializer);
    ts.forEachChild(n, collect);
  };
  collect(sf);
  const decides = (n: ts.Node) => ts.isIfStatement(n) || ts.isConditionalExpression(n) || (ts.isBinaryExpression(n) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(n.operatorToken.kind));
  const reports = (n: ts.Node) => ts.isThrowStatement(n) || (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'push' && FAILURE_LIST.test(n.expression.expression.getText()));
  const loud = new Map<string, Fn>();
  for (let grew = true; grew;) {
    grew = false;
    const reach = new Set([...known, ...loud.keys()]);
    for (const [name, fn] of all) {
      if (loud.has(name) || twice.has(name) || !fn.parameters.length) continue;
      const params = paramNames(fn);
      const usesParam = (n: ts.Node) => has(n, x => ts.isIdentifier(x) && params.has(x.text));
      // The failure hangs on the value: it stands inside the decision, or after a decision that leaves early.
      const own = has(fn.body!, n => decides(n) && usesParam(ts.isIfStatement(n) ? n.expression : n) && (has(n, reports) || (has(n, ts.isReturnStatement) && has(fn.body!, reports))));
      const hands = has(fn.body!, n => ts.isCallExpression(n) && checkCall(n, reach, reach) && n.arguments.some(usesParam));
      if (own || hands) { loud.set(name, fn); grew = true; }
    }
  }
  return loud;
}
const NONE: ReadonlySet<string> = new Set();
const paramNames = (fn: Fn) => new Set(fn.parameters.flatMap(p => ts.isIdentifier(p.name) ? [p.name.text] : p.name.elements.flatMap(e => ts.isBindingElement(e) && ts.isIdentifier(e.name) ? [e.name.text] : [])));
/** A call whose answer nobody takes: `check(x)`, `await check(x)`, `rows.forEach(r => check(r))`. A helper whose answer is kept is a step, not a verdict. */
const stands = (call: ts.Node): boolean => { let p = call.parent; while (ts.isAwaitExpression(p) || ts.isParenthesizedExpression(p) || ts.isVoidExpression(p)) p = p.parent; return ts.isExpressionStatement(p) || ts.isArrowFunction(p); };

function checkCall(call: ts.CallExpression, helpers: ReadonlySet<string>, asserts: ReadonlySet<string>): boolean {
  const f = call.expression;
  if (ts.isIdentifier(f)) return helpers.has(f.text) || asserts.has(f.text);
  return ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && asserts.has(f.expression.text) && ASSERTS.has(f.name.text);
}

const literal = (n: ts.Expression): boolean => ts.isLiteralExpression(n) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(n.kind)
  || (ts.isPrefixUnaryExpression(n) && literal(n.operand)) || (ts.isArrayLiteralExpression(n) && n.elements.every(literal))
  || (ts.isObjectLiteralExpression(n) && n.properties.every(p => ts.isPropertyAssignment(p) && literal(p.initializer)));

/** Lines of a scene that really measure: an assertion, a decision, or a call of a helper whose own text turns a wrong value into a failure.
 *  A definition, a comment, a log line, a call of fixed values and a helper that only shares the name are not measurements. */
export function sceneCheckLines(source: string, module: string, head: string, pr: number, read: SceneSourceAt): Set<string> {
  const file = parse(module, source), imported = new Set<string>(), asserts = new Set<string>(['expect']);
  for (const s of file.statements) {
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || !s.importClause) continue;
    const path = s.moduleSpecifier.text, named = s.importClause.namedBindings;
    if (/^(?:node:)?assert(?:\/strict)?$/u.test(path)) {
      if (s.importClause.name) asserts.add(s.importClause.name.text);
      if (named && ts.isNamespaceImport(named)) asserts.add(named.name.text);
      if (named && ts.isNamedImports(named)) for (const e of named.elements) if (ASSERTS.has((e.propertyName ?? e.name).text) || ['strict', 'default'].includes((e.propertyName ?? e.name).text)) asserts.add(e.name.text);
    } else if (path.startsWith('.') && named && ts.isNamedImports(named)) {
      const target = normalize(join(dirname(module), path.replace(/\.(?:js|mjs)$/u, '.ts')));
      if (!target.startsWith('src/ux-sim/')) continue; // product code answers a scene, it does not judge one
      let text: string | null = null; try { text = read(head, target, pr); } catch { /* an unreadable helper is not known to check */ }
      if (!text) continue;
      const theirs = parse(target, text), theirAsserts = new Set<string>();
      for (const t of theirs.statements) if (ts.isImportDeclaration(t) && ts.isStringLiteral(t.moduleSpecifier) && /^(?:node:)?assert/u.test(t.moduleSpecifier.text) && t.importClause?.name) theirAsserts.add(t.importClause.name.text);
      const loud = loudHelpers(theirs, theirAsserts);
      for (const e of named.elements) if (loud.has((e.propertyName ?? e.name).text)) imported.add(e.name.text);
    }
  }
  const own = loudHelpers(file, new Set([...imported, ...asserts])), helpers = new Set([...imported, ...own.keys()]);
  // A name that is bound twice or written to again cannot be told apart without running the scene.
  const bound = new Map<string, number>(), rewritten = new Set<string>();
  const count = (n: ts.Node): void => {
    if ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isImportSpecifier(n) || ts.isBindingElement(n)) && n.name && ts.isIdentifier(n.name)) bound.set(n.name.text, (bound.get(n.name.text) ?? 0) + 1);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) rewritten.add(n.left.text);
    ts.forEachChild(n, count);
  };
  count(file);
  for (const name of [...helpers]) if (bound.get(name) !== 1 || rewritten.has(name)) helpers.delete(name);

  const lines = source.split(/\r?\n/u), accepted = new Set<string>(), bodies = new Map<ts.Node, Set<string>>([...own.values()].map(fn => [fn, paramNames(fn)]));
  const visit = (n: ts.Node, handed?: Set<string>): void => {
    // Inside a helper, a decision on nothing but what it was handed is its definition; the measurement is the call.
    const own = handed;
    if (own && ts.isIfStatement(n) && !has(n.expression, x => ts.isIdentifier(x) && !own.has(x.text) && !(ts.isPropertyAccessExpression(x.parent) && x.parent.name === x) && !['JSON', 'Object', 'String'].includes(x.text))) return;
    handed = bodies.get(n) ?? handed;
    let measures = false;
    if (ts.isIfStatement(n)) measures = has(n.expression, x => (ts.isBinaryExpression(x) && COMPARES.has(x.operatorToken.kind)) || ts.isCallExpression(x) || ts.isPropertyAccessExpression(x) || ts.isPrefixUnaryExpression(x));
    else if (ts.isThrowStatement(n)) measures = true;
    else if (ts.isReturnStatement(n)) measures = !!n.expression && !literal(n.expression);
    else if (ts.isCallExpression(n)) measures = (checkCall(n, NONE, asserts) || (checkCall(n, helpers, NONE) && stands(n))) && n.arguments.some(a => !literal(a));
    if (measures) {
      const line = lines[file.getLineAndCharacterOfPosition(n.getStart(file)).line]!.trim();
      if (line.length >= 12 && !/^(?:\/\/|\*|\/\*)/u.test(line)) accepted.add(line);
    }
    ts.forEachChild(n, child => visit(child, handed));
  };
  visit(file);
  const definitions = (n: ts.Node): void => {
    if ((ts.isFunctionDeclaration(n) && n.name) || (ts.isVariableDeclaration(n) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)))) accepted.delete(lines[file.getLineAndCharacterOfPosition(n.getStart(file)).line]!.trim());
    ts.forEachChild(n, definitions);
  };
  definitions(file);
  return accepted;
}
