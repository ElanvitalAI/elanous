import ts from 'typescript';

const COMPARES = new Set([ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken]);
const EQUAL_CALLS = new Set(['isDeepStrictEqual', 'deepEquals']);
/** Reading a list of checks: `checks.find(…)`, `Object.entries({ C1, U1 }).filter(…).map(…)`. */
const LIST_CALLS = new Set(['find', 'findIndex', 'filter', 'some', 'every', 'map', 'flatMap', 'includes', 'entries', 'values', 'keys', 'join', 'slice']);
const VIEWS = new Set(['JSON', 'Object', 'String', 'Array', 'Math']);
type Bound = ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement | ts.ImportSpecifier | ts.FunctionDeclaration;

/** What an answer must be for the scene to pass: true, false, or not told for certain. */
type Want = boolean | undefined;
const not = (want: Want): Want => want === undefined ? undefined : !want;
const has = (root: ts.Node, test: (n: ts.Node) => boolean): boolean => test(root) || !!ts.forEachChild(root, n => has(n, test) || undefined);
const plain = (n: ts.Node): ts.Node => ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) || ts.isAwaitExpression(n) ? plain(n.expression) : n;
/** The function that takes this name, also out of `({ mode }) =>`. */
const parameterOf = (n: ts.Node): ts.Node | undefined => { let p = n; while (ts.isBindingElement(p) || ts.isObjectBindingPattern(p) || ts.isArrayBindingPattern(p)) p = p.parent; return ts.isParameter(p) ? p.parent : undefined; };
/** The function a node stands in; the file when it stands in none. */
const home = (n: ts.Node): ts.Node => { let p = n.parent; while (p.parent && !ts.isFunctionLike(p)) p = p.parent; return p; };
const assigns = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
const steps = (n: ts.Node): boolean => (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(n.operator);
const okOf = (n: ts.ObjectLiteralExpression) => n.properties.find(p => p.name && ts.isIdentifier(p.name) && p.name.text === 'ok');

/** VERDICT-LINES: `const ok = run.lists === 1 && run.rows === 0; return ok ? { ok: true } : { ok: false }`. The answer of the scene hangs on `ok`, so the
 *  comparisons `ok` is made of measure; the same for a list of checks that is searched for a failed one. Only a constant of the function that gives
 *  the answer counts. A value taken over without a comparison, a comparison of a thing with itself, and one between two values the scene wrote
 *  down itself say nothing about the product. */
export function verdictComparisons(file: ts.SourceFile): ts.Node[] {
  const names = new Map<string, Bound[]>(), touched = new Map<string, ts.Node[]>(), added = new Map<string, ts.Node[]>();
  const starts: [ts.Node, ts.Node, Want][] = [];
  let found = new Set<ts.Node>();
  const put = <T>(map: Map<string, T[]>, key: string, value: T) => map.set(key, [...map.get(key) ?? [], value]);
  const rootOf = (n: ts.Node): ts.Identifier | undefined => { let r = plain(n); while (ts.isPropertyAccessExpression(r) || ts.isElementAccessExpression(r)) r = plain(r.expression); return ts.isIdentifier(r) ? r : undefined; };
  const touch = (target: ts.Node, by: ts.Node) => { const root = rootOf(target); if (root) put(touched, root.text, by); };
  const isVerdict = (n: ts.Node): boolean => has(n, x => (ts.isObjectLiteralExpression(x) && !!okOf(x)) || (ts.isCallExpression(x) && x.expression.getText(file) === 'simWorldFailure'));
  /** Does the scene pass when it gets here? A throw and `{ ok: false }` say no, `{ ok: true }` says yes; both, or an `ok` still to be worked out, say nothing. */
  const passes = (n: ts.Node): Want => {
    const said = new Set<Want>();
    has(n, x => {
      const ok = ts.isObjectLiteralExpression(x) ? okOf(x) : undefined;
      const word = ok && ts.isPropertyAssignment(ok) ? plain(ok.initializer).kind : undefined;
      if (ok) said.add(word === ts.SyntaxKind.TrueKeyword ? true : word === ts.SyntaxKind.FalseKeyword ? false : undefined);
      if (ts.isThrowStatement(x) || (ts.isCallExpression(x) && x.expression.getText(file) === 'simWorldFailure')) said.add(false);
      return false;
    });
    return said.size === 1 ? [...said][0] : undefined;
  };

  const look = (n: ts.Node): void => {
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) || ts.isImportSpecifier(n) || ts.isFunctionDeclaration(n)) && n.name && ts.isIdentifier(n.name)) put(names, n.name.text, n);
    if (assigns(n)) touch(n.left, n);
    if (steps(n)) touch((n as ts.PrefixUnaryExpression).operand, n);
    if (ts.isCallExpression(n)) {
      if (ts.isPropertyAccessExpression(n.expression)) touch(n.expression.expression, n);
      for (const a of n.arguments) if (ts.isIdentifier(plain(a))) touch(a, n);
      if (n.expression.getText(file) === 'Object.assign' && n.arguments[0] && ts.isIdentifier(plain(n.arguments[0]))) for (const a of n.arguments.slice(1)) put(added, n.arguments[0].getText(file), a);
    }
    if (ts.isReturnStatement(n) && n.expression) {
      const answer = plain(n.expression);
      if (ts.isConditionalExpression(answer) && (isVerdict(answer.whenTrue) || isVerdict(answer.whenFalse))) starts.push([answer.condition, home(n), passes(answer.whenTrue) ?? not(passes(answer.whenFalse))]);
      const ok = ts.isObjectLiteralExpression(answer) ? okOf(answer) : undefined;
      if (ok) starts.push([ts.isPropertyAssignment(ok) ? ok.initializer : ok.name!, home(n), true]);
    }
    if (ts.isIfStatement(n) && has(n.thenStatement, x => ts.isThrowStatement(x) || (ts.isReturnStatement(x) && !!x.expression && isVerdict(x.expression)))) starts.push([n.expression, home(n), passes(n.thenStatement)]);
    ts.forEachChild(n, look);
  };
  look(file);

  const isBody = (n: ts.Node, fn: ts.Node): boolean => ts.isFunctionLike(fn) && (fn as ts.FunctionLikeDeclaration).body === n;
  /** What a name means where it stands: the nearest function around that binds it, and nothing when that function binds it twice. */
  const meaning = (id: ts.Identifier): Bound | undefined => {
    const all = names.get(id.text) ?? [];
    for (let at = home(id); ; at = home(at)) {
      const here = all.filter(b => (ts.isParameter(b) ? b.parent : home(b)) === at);
      if (here.length > 1) { // two `const ok` in two blocks of one function are two names: the nearest block around that holds one decides
        const block = (n: ts.Node): ts.Node => { let p = n.parent; while (!ts.isBlock(p) && !ts.isSourceFile(p) && !ts.isFunctionLike(p) && !ts.isForStatement(p) && !ts.isForOfStatement(p) && !ts.isForInStatement(p) && !ts.isCaseBlock(p)) p = p.parent; return p; };
        if (!here.every(b => ts.isVariableDeclaration(b) && ts.getCombinedNodeFlags(b) & (ts.NodeFlags.Const | ts.NodeFlags.Let))) return undefined;
        for (let p: ts.Node = id; p && p !== at; p = p.parent) { const near = here.filter(b => block(b) === p); if (near.length) return near.length === 1 ? near[0] : undefined; }
        const near = here.filter(b => block(b) === at || (isBody(block(b), at))); return near.length === 1 ? near[0] : undefined;
      }
      if (here.length) return here[0];
      if (ts.isSourceFile(at)) return undefined;
    }
  };
  const literal = (n: ts.Node): boolean => ts.isLiteralExpression(n) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(n.kind);
  /** Written down by the scene itself: fixed values, and names that never got anything from outside. What a function given to the product, or another call, puts in is not the scene's. */
  const own = (raw: ts.Node, seen: ReadonlySet<ts.Node> = new Set()): boolean => {
    const n = plain(raw), of = (x: ts.Node) => own(x, seen);
    if (n !== raw && has(raw, ts.isAwaitExpression)) return false;
    if (literal(n)) return true;
    if (ts.isIdentifier(n)) {
      if (n.text === 'undefined') return true;
      const d = meaning(n);
      if (!d) return false;
      if (seen.has(d)) return true; // asked about already: the other places decide
      // `mode === 'missing'`: which case the scene plays is the scene's own word. An item of a list that `every` walks is not.
      const taker = parameterOf(d);
      if (taker) return !(ts.isCallExpression(taker.parent) && ts.isPropertyAccessExpression(taker.parent.expression));
      if (!ts.isVariableDeclaration(d) || !ts.isVariableDeclarationList(d.parent) || ts.isForInStatement(d.parent.parent)) return false;
      if (ts.isForOfStatement(d.parent.parent)) return own(d.parent.parent.expression, new Set([...seen, d]));
      const deeper = new Set([...seen, d]);
      return (!d.initializer || own(d.initializer, deeper)) && (touched.get(n.text) ?? []).every(by => {
        const root = rootOf(assigns(by) ? by.left : n);
        if (assigns(by) && root && meaning(root) !== d) return true;
        return home(by) === home(d) && (assigns(by) ? own(by.right, deeper) : ts.isCallExpression(by) ? ts.isPropertyAccessExpression(by.expression) && by.arguments.every(a => own(a, deeper)) : true);
      });
    }
    if (ts.isPropertyAccessExpression(n)) { const root = rootOf(n), d = root && meaning(root); return !(d && (ts.isParameter(d) || ts.isBindingElement(d))) && of(n.expression); }
    if (ts.isElementAccessExpression(n)) return of(n.expression) && of(n.argumentExpression);
    if (ts.isPrefixUnaryExpression(n)) return of(n.operand);
    if (ts.isBinaryExpression(n)) return of(n.left) && of(n.right);
    if (ts.isConditionalExpression(n)) return of(n.condition) && of(n.whenTrue) && of(n.whenFalse);
    if (ts.isTemplateExpression(n)) return n.templateSpans.every(s => of(s.expression));
    if (ts.isArrayLiteralExpression(n)) return n.elements.every(e => of(ts.isSpreadElement(e) ? e.expression : e));
    if (ts.isObjectLiteralExpression(n)) return n.properties.every(p => ts.isPropertyAssignment(p) ? of(p.initializer) : ts.isShorthandPropertyAssignment(p) ? of(p.name) : ts.isSpreadAssignment(p) && of(p.expression));
    // `JSON.stringify(mine)`, `mine.join(',')`: a view of a value stays the scene's own.
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) return (VIEWS.has(n.expression.expression.getText(file)) || of(n.expression.expression)) && n.arguments.every(of);
    return false;
  };
  const measures = (a: ts.Node, b: ts.Node): boolean => plain(a).getText(file) !== plain(b).getText(file) && !(own(a) && own(b));
  /** `report.includes('5 rows')`, `/5 rows/.test(report)`: what came out holds a text the scene wrote down. */
  const holds = (n: ts.Node): boolean => {
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression) || n.arguments.length !== 1) return false;
    const on = n.expression.expression, what = n.arguments[0]!;
    if (['includes', 'startsWith', 'endsWith'].includes(n.expression.name.text)) return own(what) && !own(on);
    return n.expression.name.text === 'test' && plain(on).kind === ts.SyntaxKind.RegularExpressionLiteral && !own(what);
  };
  /** `result.rows === 3 || true` holds whatever the product does. */
  const settled = (n: ts.Node): boolean => ts.isBinaryExpression(n) && ((n.operatorToken.kind === ts.SyntaxKind.BarBarToken && [n.left, n.right].some(s => plain(s).kind === ts.SyntaxKind.TrueKeyword))
    || (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && [n.left, n.right].some(s => plain(s).kind === ts.SyntaxKind.FalseKeyword)));
  const comparisons = (n: ts.Node): void => {
    if (settled(n)) return;
    if (holds(n)) found.add(n);
    // `mode === 'blocked' ? 1 : 0` picks what is expected; the two sides may still compare.
    if (ts.isConditionalExpression(n)) { comparisons(n.whenTrue); comparisons(n.whenFalse); return; }
    // `scenes.find(scene => scene.id === 'ONE')` picks a thing by its name; what the scene thinks of it stands elsewhere.
    if (ts.isFunctionLike(n) && ts.isCallExpression(n.parent) && ts.isPropertyAccessExpression(n.parent.expression) && !['some', 'every'].includes(n.parent.expression.name.text)) return;
    if (ts.isBinaryExpression(n) && COMPARES.has(n.operatorToken.kind) && measures(n.left, n.right)) found.add(n);
    if (ts.isCallExpression(n) && n.arguments.length >= 2 && EQUAL_CALLS.has(ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : n.expression.getText(file)) && measures(n.arguments[0]!, n.arguments[1]!)) found.add(n);
    ts.forEachChild(n, comparisons);
  };

  /** LINKED-LINES: a scene also decides through a list its checks write to. A check counts when the answer looks at exactly what that check wrote:
   *  a failure written only when the check fails, or the item the answer tests. What cannot be followed for certain (a list handed on, a name set
   *  again, a helper of another file, a table of which only the length is asked) stays refused. */
  type Pick = readonly string[]; // the way into an item: ['1'], ['actual'], [] = the item itself
  type Asked = { readonly one?: Pick; readonly pair?: readonly [Pick, Pick]; /** Either side lets the item pass: a check only when each side is one for this item. */ readonly either?: readonly (readonly Asked[])[] };
  const calls: ts.CallExpression[] = [], loops: ts.ForOfStatement[] = [];
  const gather = (n: ts.Node): void => { if (ts.isCallExpression(n)) calls.push(n); if (ts.isForOfStatement(n)) loops.push(n); ts.forEachChild(n, gather); };
  gather(file);
  const isFn = (n: ts.Node | undefined): n is ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n));
  /** The function of this file a name stands for; through a parameter only when every place that fills it hands over the same one. */
  const functionOf = (id: ts.Identifier, deep = 0): ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | undefined => {
    const d = meaning(id);
    if (!d || deep > 3 || (touched.get(id.text) ?? []).some(by => assigns(by) && plain(by.left) !== by.left ? false : assigns(by) && ts.isIdentifier(by.left) && meaning(by.left) === d)) return undefined;
    if (ts.isFunctionDeclaration(d)) return d;
    if (ts.isVariableDeclaration(d)) return ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const && d.initializer && isFn(d.initializer) ? d.initializer : undefined;
    if (!ts.isParameter(d) || !isFn(d.parent)) return undefined;
    const taker = d.parent, at = taker.parameters.indexOf(d), given: (ts.Expression | undefined)[] = [];
    if (ts.isCallExpression(taker.parent) && ts.isIdentifier(taker.parent.expression)) { // `scene('one', async is => …)`: what `scene` calls its own parameter with
      const outer = functionOf(taker.parent.expression, deep + 1), slot = outer?.parameters[taker.parent.arguments.indexOf(taker as ts.Expression)];
      if (!slot || !ts.isIdentifier(slot.name)) return undefined;
      for (const c of calls) if (ts.isIdentifier(c.expression) && c.expression.text === slot.name.text && meaning(c.expression) === slot) given.push(c.arguments[at]);
    } else for (const c of calls) if (ts.isIdentifier(c.expression) && c.expression.text !== id.text && functionOf(c.expression, deep + 1) === taker) given.push(c.arguments[at]);
    const fns = given.map(g => { const x = g && plain(g); return x && ts.isIdentifier(x) ? functionOf(x, deep + 1) : isFn(x) ? x : undefined; });
    return fns.length && fns.every(f => f && f === fns[0]) ? fns[0] : undefined;
  };
  const constant = (id: ts.Identifier): ts.Expression | undefined => { const d = meaning(id); return d && ts.isVariableDeclaration(d) && d.initializer && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const ? d.initializer : undefined; };
  /** `actual` of `([, actual]) =>` or `c.actual` of `(c) =>`: where in the item it stands. */
  const pathIn = (raw: ts.Node, item: ts.BindingName): Pick | undefined => {
    let n = plain(raw); const steps: string[] = [];
    if (ts.isCallExpression(n) && n.expression.getText(file) === 'JSON.stringify' && n.arguments.length === 1) n = plain(n.arguments[0]!);
    while (ts.isPropertyAccessExpression(n)) { steps.unshift(n.name.text); n = plain(n.expression); }
    if (!ts.isIdentifier(n)) return undefined;
    if (ts.isIdentifier(item)) return meaning(n) === item.parent ? steps : undefined;
    const at = item.elements.findIndex(e => ts.isBindingElement(e) && ts.isIdentifier(e.name) && e.name.text === (n as ts.Identifier).text && !e.initializer && !e.dotDotDotToken);
    if (at < 0) return undefined;
    const e = item.elements[at] as ts.BindingElement;
    if (meaning(n) !== e) return undefined;
    return [ts.isArrayBindingPattern(item) ? String(at) : (e.propertyName ?? e.name).getText(file), ...steps];
  };
  /** What a test asks of an item: that one part of it holds, or that two parts agree. `want` = what the test must say for the item to pass. Where one side is
   *  enough (`a || b` that must hold, `a && b` that must not), the other side can hide a failure. */
  const asked = (raw: ts.Node, item: ts.BindingName, want: Want, seen = 0): Asked[] => {
    const n = plain(raw);
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) return asked(n.operand, item, not(want), seen);
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(n.operatorToken.kind)) {
      const sides = [asked(n.left, item, want, seen), asked(n.right, item, want, seen)];
      if (want === (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)) return sides.flat();
      // `why && !why(r)`: the first side only asks whether there is a check at all.
      const given = n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && ts.isIdentifier(plain(n.left)) ? plain(n.left).getText(file) : undefined;
      if (given && has(n.right, x => ts.isCallExpression(x) && x.expression.getText(file) === given)) return sides[0]!;
      return sides.every(s => s.length) ? [{ either: sides }] : [];
    }
    const sides = ts.isBinaryExpression(n) && COMPARES.has(n.operatorToken.kind) ? [n.left, n.right]
      : ts.isCallExpression(n) && n.arguments.length >= 2 && EQUAL_CALLS.has(ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : n.expression.getText(file)) ? [n.arguments[0]!, n.arguments[1]!] : undefined;
    if (sides) {
      const [a, b] = sides.map(s => pathIn(s, item));
      if (a && b) return a.join('.') === b.join('.') ? [] : [{ pair: [a, b] }];
      const side = a ?? b, other = plain(a ? sides[1]! : sides[0]!);
      return side && [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(other.kind) ? [{ one: side }] : [];
    }
    const path = pathIn(n, item);
    if (path) return [{ one: path }];
    const init = ts.isIdentifier(n) && seen < 3 ? constant(n) : undefined;
    return init ? asked(init, item, want, seen + 1) : [];
  };
  const part = (raw: ts.Node, path: Pick): ts.Expression | undefined => {
    let n = plain(raw) as ts.Expression;
    for (const step of path) {
      let next: ts.Expression | undefined;
      if (ts.isArrayLiteralExpression(n) && !n.elements.some(ts.isSpreadElement)) next = n.elements[Number(step)];
      else if (ts.isObjectLiteralExpression(n) && !n.properties.some(ts.isSpreadAssignment)) for (const p of n.properties) {
        if (ts.isPropertyAssignment(p) && p.name.getText(file) === step) next = p.initializer; else if (ts.isShorthandPropertyAssignment(p) && p.name.text === step) next = p.name;
      }
      if (!next) return undefined;
      n = plain(next) as ts.Expression;
    }
    return n;
  };
  /** What this part finds by itself, without adding it. */
  const alone = (part: () => void): Set<ts.Node> => { const kept = found, was = new Set(done), had = new Set(counted); found = new Set(); try { part(); return found; } finally { found = kept; done.clear(); was.forEach(d => done.add(d)); counted.clear(); had.forEach(d => counted.add(d)); } };
  /** One written item, tested the way the answer tests it. Inside a helper the values are its parameters, so its calls carry the check. */
  const weigh = (item: ts.Expression, tests: readonly Asked[], at: ts.Node): void => {
    for (const test of tests) {
      if (test.either) { const each = test.either.map(side => alone(() => weigh(item, side, at))); for (const n of each[0]!) if (each.every(s => s.has(n))) found.add(n); }
      if (test.one) { const v = part(item, test.one); if (v) judge(v, undefined, at); }
      if (test.pair) { const a = part(item, test.pair[0]), b = part(item, test.pair[1]); if (a && b) judge(a, b, at); }
    }
  };
  const judge = (a: ts.Expression, b: ts.Expression | undefined, at: ts.Node): void => {
    const fn = home(at), slot = (n: ts.Node | undefined) => { const x = n && plain(n), d = x && ts.isIdentifier(x) ? meaning(x) : undefined; return d && ts.isParameter(d) && d.parent === fn ? (fn as ts.FunctionLikeDeclaration).parameters.indexOf(d) : -1; };
    const i = slot(a), j = slot(b);
    if (i < 0 && j < 0) { if (b) { if (measures(a, b)) found.add(at); } else { const before = found.size; comparisons(a); if (found.size > before) found.add(at); follow(a, fn, undefined); } return; }
    if (!isFn(fn) || (b && (i < 0 || j < 0))) return;
    for (const c of calls) if (ts.isIdentifier(c.expression) && functionOf(c.expression) === fn && !c.arguments.some(ts.isSpreadElement)) {
      const fallback = b ? (fn as ts.FunctionLikeDeclaration).parameters[j]!.initializer : undefined, x = c.arguments[i], y = b ? c.arguments[j] ?? (fallback && literal(fallback) ? fallback : undefined) : undefined;
      if (x && (!b || y)) judge(x, y, c);
    }
  };
  /** Every way the constant list or record `d` is filled; nothing when it is handed on, emptied or set in a way that is not a plain write. */
  const written = (d: ts.VariableDeclaration): { item: ts.Expression; at: ts.Node }[] | undefined => {
    const name = (d.name as ts.Identifier).text, out: { item: ts.Expression; at: ts.Node }[] = [];
    const init = plain(d.initializer!);
    if (ts.isArrayLiteralExpression(init)) { for (const e of init.elements) if (!ts.isSpreadElement(e)) out.push({ item: e, at: e }); }
    else if (ts.isObjectLiteralExpression(init)) { for (const p of init.properties) if (ts.isPropertyAssignment(p)) out.push({ item: p.initializer, at: p }); }
    else return undefined;
    for (const by of touched.get(name) ?? []) {
      const target = assigns(by) ? by.left : ts.isCallExpression(by) ? by.expression : undefined, root = target && rootOf(target);
      if (assigns(by)) {
        if (!root || root.text !== name || meaning(root) !== d) continue;
        if (by.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isObjectLiteralExpression(init) || plain((plain(by.left) as ts.PropertyAccessExpression).expression) !== root) return undefined;
        out.push({ item: by.right, at: by });
      } else if (ts.isCallExpression(by)) {
        const on = ts.isPropertyAccessExpression(by.expression) ? plain(by.expression.expression) : undefined;
        if (on && ts.isIdentifier(on) && on.text === name) {
          if (meaning(on) !== d) continue;
          const verb = (by.expression as ts.PropertyAccessExpression).name.text;
          if (verb === 'push') { for (const a of by.arguments) if (!ts.isSpreadElement(a)) out.push({ item: a, at: by }); }
          else if (!LIST_CALLS.has(verb) && !['sort', 'forEach'].includes(verb)) return undefined;
        } else if (by.arguments.some(a => { const x = plain(a); return ts.isIdentifier(x) && x.text === name && meaning(x) === d; }) && !/^(?:Object\.\w+|JSON\.stringify|String)$/u.test(by.expression.getText(file))) return undefined;
      } else return undefined;
    }
    return out;
  };
  /** The test a write stands behind, inside its own function: `if (!ok) failures.push(…)`. */
  const guards = (at: ts.Node): { test: ts.Expression; want: Want }[] => { const out: { test: ts.Expression; want: Want }[] = []; for (let n = at; n.parent && !ts.isFunctionLike(n.parent); n = n.parent) {
    if (ts.isIfStatement(n.parent) && n.parent.thenStatement === n) out.push({ test: n.parent.expression, want: false });
    if (ts.isBinaryExpression(n.parent) && n.parent.right === n && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(n.parent.operatorToken.kind)) out.push({ test: n.parent.left, want: n.parent.operatorToken.kind === ts.SyntaxKind.BarBarToken });
  } return out; };
  const counted = new Set<ts.Node>();
  /** The answer asks whether anything was written: each write counts by the test it stands behind. */
  const failures = (d: ts.VariableDeclaration): void => {
    if (counted.has(d)) return; counted.add(d);
    const all = written(d); if (!all?.length || all.some(w => !guards(w.at).length)) return;
    for (const w of all) for (const { test: guard, want } of guards(w.at)) {
      const fn = home(w.at);
      if (!isFn(fn) || !fn.parameters.length) { comparisons(guard); follow(guard, fn, want); continue; }
      for (const p of fn.parameters) if (ts.isIdentifier(p.name)) for (const test of asked(guard, p.name, want)) if (test.one && !test.one.length) judge(p.name, undefined, w.at);
      const names = fn.parameters.flatMap(p => ts.isIdentifier(p.name) ? [p.name] : []);
      for (const a of names) for (const b of names) if (a !== b && agrees(guard, a, b)) judge(a, b, w.at);
      comparisons(guard); follow(guard, fn, want);
    }
  };
  /** Does this test ask whether the two parameters agree? */
  const agrees = (raw: ts.Node, a: ts.Identifier, b: ts.Identifier, deep = 0): boolean => {
    const n = plain(raw), view = (x: ts.Node): ts.Node => { const v = plain(x); return ts.isCallExpression(v) && v.expression.getText(file) === 'JSON.stringify' ? plain(v.arguments[0]!) : v; };
    if (ts.isPrefixUnaryExpression(n)) return agrees(n.operand, a, b, deep);
    const sides = ts.isBinaryExpression(n) && COMPARES.has(n.operatorToken.kind) ? [n.left, n.right] : ts.isCallExpression(n) && n.arguments.length >= 2 && EQUAL_CALLS.has(ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : n.expression.getText(file)) ? [n.arguments[0]!, n.arguments[1]!] : undefined;
    if (sides) { const [x, y] = sides.map(view); return !!x && !!y && ts.isIdentifier(x) && ts.isIdentifier(y) && meaning(x) === a.parent && meaning(y) === b.parent; }
    const init = ts.isIdentifier(n) && deep < 3 ? constant(n) : undefined;
    return !!init && agrees(init, a, b, deep + 1);
  };
  /** The answer looks into the items: `checks.filter(([, pass]) => !pass)`, `checks.every(Boolean)`, `for (const check of checks) if (check.actual !== check.expected) return …`. */
  const items = (d: ts.VariableDeclaration, tests: readonly Asked[]): void => { if (!tests.length) return; for (const w of written(d) ?? []) weigh(w.item, tests, w.at); };
  const listOf = (raw: ts.Node): { d: ts.VariableDeclaration; view: 'items' | 'entries' | 'keys' } | undefined => {
    const n = plain(raw);
    if (ts.isCallExpression(n) && n.expression.getText(file) === 'Object.entries' && n.arguments.length === 1) { const l = listOf(n.arguments[0]!); return l && { ...l, view: 'entries' }; }
    if (ts.isCallExpression(n) && n.expression.getText(file) === 'Object.keys' && n.arguments.length === 1) { const l = listOf(n.arguments[0]!); return l && { ...l, view: 'keys' }; }
    if (ts.isCallExpression(n) && n.expression.getText(file) === 'Object.values' && n.arguments.length === 1) return listOf(n.arguments[0]!);
    if (!ts.isIdentifier(n)) return undefined;
    const d = meaning(n);
    return d && ts.isVariableDeclaration(d) && ts.isIdentifier(d.name) && d.initializer && ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const ? { d, view: 'items' } : undefined;
  };
  const inEntry = (tests: readonly Asked[]): Asked[] => tests.flatMap((t): Asked[] => t.either ? (sides => sides.every(s => s.length) ? [{ either: sides }] : [])(t.either.map(inEntry)) : t.one ? t.one[0] === '1' ? [{ one: t.one.slice(1) }] : [] : t.pair![0][0] === '1' && t.pair![1][0] === '1' ? [{ pair: [t.pair![0].slice(1), t.pair![1].slice(1)] }] : []);
  /** How much of a list an answer asks for: every item must hold (`every`), no item may match (`none`), one is enough (`any`), or not told for certain. */
  type Reach = 'every' | 'none' | 'any' | undefined;
  /** The items a quantifier looks at. `any` says nothing about the others: `rows.some(r => r.ok)` holds beside a failed row. */
  const lookedInto = (call: ts.CallExpression, reach: Reach): void => {
    const on = call.expression as ts.PropertyAccessExpression, list = listOf(on.expression), by = call.arguments[0] && plain(call.arguments[0]!);
    if (!list || !by || !reach || reach === 'any') return;
    if (on.name.text === 'includes') { if (by.kind === ts.SyntaxKind.FalseKeyword && list.view === 'items') items(list.d, [{ one: [] }]); return; }
    if (ts.isIdentifier(by) && by.text === 'Boolean') { if (list.view === 'items' && reach === 'every') items(list.d, [{ one: [] }]); return; }
    if (!isFn(by) || !by.parameters[0] || !by.body || ts.isBlock(by.body)) return;
    const item = by.parameters[0].name;
    if (list.view === 'keys') { // `Object.keys(checks).filter(k => !checks[k])`
      const x = plain(by.body), v = ts.isPrefixUnaryExpression(x) ? plain(x.operand) : x;
      if (ts.isElementAccessExpression(v) && listOf(v.expression)?.d === list.d && ts.isIdentifier(item) && ts.isIdentifier(v.argumentExpression) && meaning(v.argumentExpression) === item.parent) items(list.d, [{ one: [] }]);
      return;
    }
    const tests = asked(by.body, item, reach === 'every');
    items(list.d, list.view === 'entries' ? inEntry(tests) : tests);
  };
  const done = new Set<ts.Node>(), sized = new Set<ts.Node>();
  const isCallOf = (n: ts.Node, verbs: readonly string[]): n is ts.CallExpression => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && verbs.includes(n.expression.name.text);
  /** Walks on to the list a call works on. */
  const under = (n: ts.CallExpression, where: ts.Node, parts: Want = undefined): void => { const on = (n.expression as ts.PropertyAccessExpression).expression; if (on.getText(file) === 'Object') n.arguments.forEach(a => follow(a, where, parts)); else follow(on, where, parts); };
  /** Does every value of the list have to be true: `Object.values(checks).every(Boolean)`, `!Object.values(checks).includes(false)`? */
  const allTrue = (n: ts.CallExpression, reach: Reach): Want => { const by = n.arguments[0] && plain(n.arguments[0]!); return (reach === 'every' && !!by && ts.isIdentifier(by) && by.text === 'Boolean') || (reach === 'none' && isCallOf(n, ['includes']) && by?.kind === ts.SyntaxKind.FalseKeyword) || undefined; };
  /** The answer asks how long a list is. `reach`: must the list be empty (`none`), hold every item of the list it was taken from (`every`), or only something (`any`)? */
  const size = (raw: ts.Node, where: ts.Node, reach: Reach): void => {
    const n = plain(raw);
    if (isCallOf(n, ['filter'])) { lookedInto(n, reach); if (reach !== 'any') under(n, where, allTrue(n, reach)); return; }
    if (ts.isIdentifier(n)) {
      const list = listOf(n), made = list && plain(list.d.initializer!);
      if (list && made && (ts.isArrayLiteralExpression(made) || ts.isObjectLiteralExpression(made))) { if (reach === 'none') failures(list.d); if (reach !== 'any') follow(n, where, undefined); return; }
      if (list && made && !done.has(list.d) && !sized.has(list.d) && home(list.d) === where) { sized.add(list.d); if (reach !== 'any') comparisons(made); size(made, where, reach); sized.delete(list.d); }
      return;
    }
    if (isCallOf(n, ['map', 'flatMap'])) { size((n.expression as ts.PropertyAccessExpression).expression, where, reach); return; }
    if (reach !== 'any') follow(n, where, undefined);
  };
  const sizeOf = (raw: ts.Node): ts.Node | undefined => { const held = plain(raw), n = plain((ts.isIdentifier(held) && constant(held)) || held); return ts.isPropertyAccessExpression(n) && ['length', 'size'].includes(n.name.text) ? n.expression : undefined; };
  const numberOf = (raw: ts.Node): number | undefined => { const n = plain(raw); return ts.isNumericLiteral(n) ? Number(n.text) : ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(n.operand) ? -Number(n.operand.text) : undefined; };
  const holdsFor = (kind: ts.SyntaxKind, a: number, b: number): boolean => { switch (kind) {
    case ts.SyntaxKind.LessThanToken: return a < b; case ts.SyntaxKind.GreaterThanToken: return a > b;
    case ts.SyntaxKind.LessThanEqualsToken: return a <= b; case ts.SyntaxKind.GreaterThanEqualsToken: return a >= b;
    case ts.SyntaxKind.EqualsEqualsToken: case ts.SyntaxKind.EqualsEqualsEqualsToken: return a === b; default: return a !== b;
  } };
  const repeated = (at: ts.Node): boolean => { for (let p = at.parent; p && !ts.isFunctionLike(p); p = p.parent) if (ts.isIterationStatement(p, false)) return true; return false; };
  /** `failed.length === 0`, `rows.filter(ok).length === rows.length`: what a comparison of a length asks of the list. False when it is no such comparison. */
  const sizeAsked = (n: ts.BinaryExpression, where: ts.Node, want: Want): boolean => {
    const left = sizeOf(n.left), list = left ?? sizeOf(n.right), other = left ? n.right : n.left, k = numberOf(other);
    if (!list) return false;
    const same = [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken].includes(n.operatorToken.kind) ? want : [ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(n.operatorToken.kind) ? not(want) : undefined;
    const picked = plain(list), init = ts.isIdentifier(picked) ? constant(picked) : undefined, filter = isCallOf(picked, ['filter']) ? picked : init && isCallOf(plain(init), ['filter']) ? plain(init) as ts.CallExpression : undefined;
    const from = filter && listOf((filter.expression as ts.PropertyAccessExpression).expression);
    const all = from && ((sizeOf(other) && listOf(sizeOf(other)!)?.d === from.d) || (k !== undefined && k > 0 && written(from.d)?.length === k && written(from.d)!.every(w => home(w.at) === home(from.d) && !repeated(w.at))));
    if (same && all) { size(list, where, 'every'); return true; }
    if (k === undefined) return false;
    const at = (length: number) => left ? holdsFor(n.operatorToken.kind, length, k) : holdsFor(n.operatorToken.kind, k, length);
    const none = at(0), some = [1, 2, 3, 1e6].map(at);
    if (some.every(s => s === none)) return true; // `length >= 0` holds for every list
    size(list, where, want === undefined || some.some(s => s !== some[0]) ? undefined : none === want ? 'none' : 'any');
    return true;
  };
  /** Follows an answer back to the constants it hangs on, inside its own function. `want` = what it must be for the scene to pass. */
  const follow = (raw: ts.Node, where: ts.Node, want: Want): void => {
    const n = plain(raw), on = (x: ts.Node, wanted: Want = undefined) => follow(x, where, wanted);
    if (settled(n)) return;
    if (ts.isIdentifier(n)) {
      const d = meaning(n);
      if (!d || done.has(d) || !ts.isVariableDeclaration(d) || !d.initializer || home(d) !== where || !(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const)) return;
      done.add(d); comparisons(d.initializer); on(d.initializer, want);
      for (const more of added.get(n.text) ?? []) on(more);
    } else if (ts.isPrefixUnaryExpression(n)) on(n.operand, n.operator === ts.SyntaxKind.ExclamationToken ? not(want) : undefined);
    else if (ts.isBinaryExpression(n)) {
      if ([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(n.operatorToken.kind)) { on(n.left, want); on(n.right, want); return; }
      if (COMPARES.has(n.operatorToken.kind)) {
        if (sizeAsked(n, where, want)) return;
        const other = [n.left, n.right].find(s => [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(plain(s).kind) || plain(s).getText(file) === 'undefined');
        if (other) { const equal = ![ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(n.operatorToken.kind); on(other === n.left ? n.right : n.left, (plain(other).kind === ts.SyntaxKind.TrueKeyword) === equal ? want : not(want)); return; }
      }
      on(n.left); on(n.right);
    } else if (ts.isPropertyAccessExpression(n)) { if (['length', 'size'].includes(n.name.text)) size(n.expression, where, want === undefined ? undefined : want ? 'any' : 'none'); }
    else if (ts.isArrayLiteralExpression(n)) n.elements.forEach(e => on(ts.isSpreadElement(e) ? e.expression : e));
    else if (ts.isObjectLiteralExpression(n)) for (const p of n.properties) { if (ts.isPropertyAssignment(p)) on(p.initializer, want); else if (ts.isShorthandPropertyAssignment(p)) on(p.name, want); }
    else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && LIST_CALLS.has(n.expression.name.text)) {
      const verb = n.expression.name.text, reach: Reach = want === undefined ? undefined : verb === 'every' ? want ? 'every' : 'any' : ['some', 'find', 'includes'].includes(verb) ? want ? 'any' : 'none' : undefined;
      lookedInto(n, reach);
      if (reach !== 'any' || verb === 'includes') under(n, where, allTrue(n, reach) ?? (['values', 'entries'].includes(verb) ? want : undefined));
    }
  };
  for (const [answer, where, want] of starts) follow(answer, where, want);
  for (const loop of loops) { // a table walked item by item, where a bad item ends the scene
    const list = listOf(loop.expression), one = ts.isVariableDeclarationList(loop.initializer) ? loop.initializer.declarations[0]?.name : undefined;
    if (!list || !one || list.view === 'keys') continue;
    for (const [answer, , want] of starts) if (want !== true && has(loop.statement, x => x === answer)) { const tests = asked(answer, one, want); items(list.d, list.view === 'entries' ? inEntry(tests) : tests); }
  }
  return [...found];
}
