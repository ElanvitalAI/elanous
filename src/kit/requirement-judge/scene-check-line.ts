import ts from 'typescript';
import { dirname, join, normalize } from 'node:path';
import type { SceneSourceAt } from './sim-evidence-scenes.js';
import { verdictComparisons } from './scene-verdict-line.js';

type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
const COMPARES = new Set([ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken]);
const ASSERTS = new Set(['equal', 'strictEqual', 'deepEqual', 'deepStrictEqual', 'notEqual', 'notStrictEqual', 'notDeepEqual', 'notDeepStrictEqual', 'ok', 'match', 'doesNotMatch', 'throws', 'rejects', 'doesNotThrow', 'doesNotReject']);
/** A list a failed check is written to. Any other list is ordinary collecting, not a verdict. */
const FAILURE_LIST = /fail|error|problem|wrong|miss|broken|bad|red/iu;
const has = (root: ts.Node, test: (n: ts.Node) => boolean): boolean => test(root) || !!ts.forEachChild(root, n => has(n, test) || undefined);
const parse = (path: string, text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** Named functions of one file that turn a wrong value into a failure: they decide on a value and throw or write a failure, or hand the value to such a function. */
function loudHelpers(sf: ts.SourceFile, known: ReadonlySet<string>, sameName = false): Map<string, Fn> {
  const all = new Map<string, Fn>(), twice = new Set<string>(), others = new Map<string, Fn[]>();
  const collect = (n: ts.Node): void => {
    const add = (name: string, fn: Fn) => { if (all.has(name)) { twice.add(name); others.set(name, [...others.get(name) ?? [], all.get(name)!]); } all.set(name, fn); };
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
      if (loud.has(name) || (twice.has(name) && !sameName)) continue;
      // Two scenes of one file may each have their `check`: it counts when every one of them turns a wrong value into a failure.
      if (![fn, ...others.get(name) ?? []].every(one => isLoud(one, reach))) continue;
      loud.set(name, fn); grew = true;
    }
  }
  return loud;
  function isLoud(fn: Fn, reach: ReadonlySet<string>): boolean {
      if (!fn.parameters.length) return false;
      const params = paramNames(fn);
      const usesParam = (n: ts.Node) => has(n, x => ts.isIdentifier(x) && params.has(x.text));
      // The failure hangs on the value: it stands inside the decision, or after a decision that leaves early.
      const own = has(fn.body!, n => decides(n) && usesParam(ts.isIfStatement(n) ? n.expression : n) && (has(n, reports) || (has(n, ts.isReturnStatement) && has(fn.body!, reports))));
      const hands = has(fn.body!, n => ts.isCallExpression(n) && checkCall(n, reach, reach) && n.arguments.some(usesParam));
      return own || hands;
  }
}
function functionsNamed(n: ts.Node, into: Map<string, Fn[]>): void {
  const add = (name: string, fn: Fn) => into.set(name, [...into.get(name) ?? [], fn]);
  if (ts.isFunctionDeclaration(n) && n.name && n.body) add(n.name.text, n);
  if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) add(n.name.text, n.initializer);
  ts.forEachChild(n, child => functionsNamed(child, into));
}
const NONE: ReadonlySet<string> = new Set();
const bare = (n: ts.Node): ts.Node => ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isAwaitExpression(n) ? bare(n.expression) : n;
/** `rows === rows` is true whatever the product does. */
const itself = (n: ts.Node): boolean => ts.isBinaryExpression(n) && COMPARES.has(n.operatorToken.kind) && bare(n.left).getText() === bare(n.right).getText();
/** `rows.length`, `counts.size`: a number the product gave, and nothing that says which one was promised. */
const amount = (n: ts.Node): boolean => { const x = bare(n); return (ts.isPropertyAccessExpression(x) && ['length', 'size'].includes(x.name.text)) || (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken && ts.isPrefixUnaryExpression(x.operand) && amount(x.operand.operand)); };
/** Says nothing about the product: a fixed value, a thing compared with itself, or such things joined together. */
const empty = (n: ts.Expression): boolean => { const x = bare(n) as ts.Expression; return literal(x) || itself(x)
  || (ts.isBinaryExpression(x) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(x.operatorToken.kind) && empty(x.left) && empty(x.right)); };
/** What a check is handed really compares: `check('rows', rows.length)` and `check('same', rows === rows)` do not, `equal('rows', rows.length, 3)` does. */
const handsAComparison = (args: readonly ts.Expression[]): boolean => {
  const isLabel = (a: ts.Expression) => ts.isStringLiteralLike(a) || ts.isTemplateExpression(a), given = args.filter(a => !empty(a) && !isLabel(a));
  if (!given.length) return args.some(ts.isTemplateExpression) && !args.every(a => ts.isTemplateExpression(a) || a.kind === ts.SyntaxKind.TrueKeyword || a.kind === ts.SyntaxKind.FalseKeyword);
  return !(given.length === 1 && amount(given[0]!) && args.every(a => a === given[0] || isLabel(a)));
};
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
export function sceneCheckLines(source: string, module: string, head: string, pr: number, read: SceneSourceAt, options: { /** VERDICT-LINES: also the comparisons an answer hangs on, and checks the plain rule walks past */ readonly verdicts?: boolean } = {}): Set<string> {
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
  const own = loudHelpers(file, new Set([...imported, ...asserts]), options.verdicts), helpers = new Set([...imported, ...own.keys()]);
  // A name that is bound twice or written to again cannot be told apart without running the scene.
  const bound = new Map<string, number>(), rewritten = new Set<string>();
  const count = (n: ts.Node): void => {
    if ((ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isImportSpecifier(n) || ts.isBindingElement(n)) && n.name && ts.isIdentifier(n.name)) bound.set(n.name.text, (bound.get(n.name.text) ?? 0) + 1);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) rewritten.add(n.left.text);
    ts.forEachChild(n, count);
  };
  count(file);
  const named = new Map<string, Fn[]>();
  if (options.verdicts) functionsNamed(file, named);
  for (const name of [...helpers]) if ((bound.get(name) !== 1 && bound.get(name) !== named.get(name)?.length) || rewritten.has(name)) helpers.delete(name);

  const lines = source.split(/\r?\n/u), accepted = new Set<string>(), bodies = new Map<ts.Node, Set<string>>([...own].flatMap(([name, fn]) => named.get(name) ?? [fn]).map(fn => [fn, paramNames(fn)]));
  const accept = (n: ts.Node): void => {
    const line = lines[file.getLineAndCharacterOfPosition(n.getStart(file)).line]!.trim();
    if (line.length >= 12 && !/^(?:\/\/|\*|\/\*)/u.test(line)) accepted.add(line);
  };
  // A check written over several lines measures on the line of its comparison, not on the line that says «check(».
  const compared = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && COMPARES.has(n.operatorToken.kind) && !itself(n) && !(literal(n.left) && literal(n.right))) accept(n);
    if (ts.isPropertyAssignment(n) && has(n.initializer, x => ts.isBinaryExpression(x) && COMPARES.has(x.operatorToken.kind) && !itself(x) && !(literal(x.left) && literal(x.right)))) accept(n);
    ts.forEachChild(n, compared);
  };
  const judged = new Set<string>();
  const names = (n: ts.Node): void => { if (ts.isIdentifier(n)) judged.add(n.text); ts.forEachChild(n, names); };
  // `check('English', 'a')` with `actual = shell` in the helper: the value it looks at is the helper's own default.
  const byDefault = (call: ts.CallExpression): boolean => options.verdicts === true && ts.isIdentifier(call.expression) && own.has(call.expression.text)
    && ts.isExpressionStatement(ts.isAwaitExpression(call.parent) ? call.parent.parent : call.parent)
    && (named.get(call.expression.text) ?? []).every(fn => fn.parameters.slice(call.arguments.length).some(p => !!p.initializer && !literal(p.initializer)));
  const visit = (n: ts.Node, handed?: Set<string>, defining = false): void => {
    // Inside a helper, a decision on nothing but what it was handed is its definition; the measurement is the call.
    const own = handed;
    if (own && ts.isIfStatement(n) && !has(n.expression, x => ts.isIdentifier(x) && !own.has(x.text) && !(ts.isPropertyAccessExpression(x.parent) && x.parent.name === x) && !['JSON', 'Object', 'String'].includes(x.text))) {
      // `if (!edges) { assert.equal(result.count, 3); }` stands in such a decision and still looks at a result.
      if (!options.verdicts) return;
      ts.forEachChild(n, child => visit(child, own, true)); return;
    }
    if (bodies.has(n)) defining = false;
    handed = bodies.get(n) ?? handed;
    let measures = false;
    if (ts.isIfStatement(n)) measures = !defining && !empty(n.expression) && has(n.expression, x => (ts.isBinaryExpression(x) && COMPARES.has(x.operatorToken.kind)) || ts.isCallExpression(x) || ts.isPropertyAccessExpression(x) || ts.isPrefixUnaryExpression(x));
    else if (ts.isThrowStatement(n)) measures = !defining;
    else if (ts.isReturnStatement(n)) measures = !defining && !!n.expression && !empty(n.expression) && !amount(n.expression);
    else if (ts.isCallExpression(n)) measures = (checkCall(n, NONE, asserts) || (checkCall(n, helpers, NONE) && stands(n))) && (handsAComparison(n.arguments) || byDefault(n))
      && (!defining || n.arguments.some(a => has(a, x => ts.isIdentifier(x) && !handed!.has(x.text) && !(ts.isPropertyAccessExpression(x.parent) && x.parent.name === x))));
    if (measures) { accept(n); compared(n); names(n); }
    if (ts.isIfStatement(n) && has(n.thenStatement, x => ts.isThrowStatement(x))) names(n.expression); // `if (bad) throw …` looks at `bad`
    ts.forEachChild(n, child => visit(child, handed, defining));
  };
  visit(file);
  // Comparisons collected in a value that a check looks at later: `const facts = { once: run.lists === 1 }; if (Object.values(facts).includes(false)) …`
  const values: ts.VariableDeclaration[] = [];
  const gather = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && !ts.isArrowFunction(n.initializer) && !ts.isFunctionExpression(n.initializer) && bound.get(n.name.text) === 1) values.push(n);
    ts.forEachChild(n, gather);
  };
  gather(file);
  for (let left = values, grew = true; grew;) {
    grew = false;
    left = left.filter(v => {
      if (!judged.has((v.name as ts.Identifier).text)) return true;
      if (ts.isObjectLiteralExpression(v.initializer!) || ts.isArrayLiteralExpression(v.initializer!)) compared(v.initializer!);
      names(v.initializer!); grew = true;
      return false;
    });
  }
  if (options.verdicts) for (const node of verdictComparisons(file)) accept(node);
  const definitions = (n: ts.Node): void => {
    if ((ts.isFunctionDeclaration(n) && n.name) || (ts.isVariableDeclaration(n) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)))) accepted.delete(lines[file.getLineAndCharacterOfPosition(n.getStart(file)).line]!.trim());
    ts.forEachChild(n, definitions);
  };
  definitions(file);
  // The wider rule only adds: what counts for every other reader of these lines counts here too.
  if (options.verdicts) for (const line of sceneCheckLines(source, module, head, pr, read)) accepted.add(line);
  return accepted;
}
