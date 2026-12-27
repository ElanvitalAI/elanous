/**
 * An answer that may come later, read as if it were here. `if (store.activeForAuth(id))` is always true when the store answers later, and
 * a door stands open. The usual lint rule sees only a value that is always a promise; the member store's are «an answer or a promise».
 * No such lint rule runs here, so a value that is always a promise is seen too, where it is read as yes or no (ORG-CODE-ANSWER-WAITED).
 */
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const K = ts.SyntaxKind, OR = new Set([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken]);
const COMPARE = new Set([K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken, K.LessThanToken, K.GreaterThanToken,
  K.LessThanEqualsToken, K.GreaterThanEqualsToken, K.PlusToken, K.MinusToken, K.InKeyword]);
const wraps = (n: ts.Node) => ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n);
const EMPTY = ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void;
const UNTYPED = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;

/** Files that ask a store which may answer later. */
export const asksLater = (text: string) => /\bMemberServerStore\b|\/later\.js'|\bLater</.test(text);

/** Every place in `files` that reads such an answer without waiting: `file:line text`. */
export function answersReadTooSoon(program: ts.Program, files: readonly string[], root: string): string[] {
  const checker = program.getTypeChecker(), found: string[] = [];
  const promise = (type: ts.Type) => !(type.flags & UNTYPED) && !!checker.getPropertyOfType(type, 'then');
  const parts = (type: ts.Type) => type.isUnion() ? type.types : [type];
  /** An answer or a promise of one. «A promise or nothing» is a variable that says whether work is running, and is fine to ask. */
  const unsure = (type: ts.Type) => parts(type).some(promise) && parts(type).some(part => !promise(part) && !(part.flags & EMPTY));
  /** Always a promise. Read as yes or no it is always yes; «a promise or nothing» stays out, as above. */
  const always = (type: ts.Type) => parts(type).every(promise);
  const ofStore = (n: ts.Node) => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && parts(checker.getTypeAtLocation(n)).some(promise)
    && /store$/i.test(n.expression.expression.getText());
  /** `a || b` is judged by its parts. */
  const joined = (n: ts.Node) => ts.isBinaryExpression(n) && OR.has(n.operatorToken.kind);
  const line = (n: ts.Node) => { const file = n.getSourceFile(); return `${file.fileName.replace(`${root}/`, '')}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${n.getText().replace(/\s+/g, ' ').slice(0, 100)}`; };
  const PICKS = new Set(['filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex']);
  /** Where a value is read as yes or no. */
  const yesNo = (top: ts.Node, p: ts.Node) => (ts.isIfStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p)) && p.expression === top || (ts.isForStatement(p) || ts.isConditionalExpression(p)) && p.condition === top
    || ts.isPrefixUnaryExpression(p) && p.operator === K.ExclamationToken || ts.isBinaryExpression(p) && OR.has(p.operatorToken.kind) && p.left === top;
  /** Two kept promises may be compared: «is it still the same work?» */
  const compared = (p: ts.Node) => ts.isBinaryExpression(p) && COMPARE.has(p.operatorToken.kind);
  const look = (n: ts.Node): void => {
    // `rows.filter(async row => …)` keeps every row: the list reads the promise as yes.
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && PICKS.has(n.expression.name.text) && n.arguments[0]
      && checker.getTypeAtLocation(n.arguments[0]).getCallSignatures().some(call => parts(checker.getReturnTypeOfSignature(call)).some(promise))) found.push(line(n));
    if (ts.isExpression(n) && !wraps(n) && !ts.isAwaitExpression(n) && !joined(n)) {
      const type = checker.getTypeAtLocation(n), later = ofStore(n) || unsure(type);
      let top: ts.Node = n; while (wraps(top.parent)) top = top.parent;
      const p = top.parent, loose = () => { const want = checker.getContextualType(top as ts.Expression); return !!want && !!(want.flags & UNTYPED); };
      const soon = (later || always(type)) && yesNo(top, p) || (later || always(type) && ts.isCallExpression(n)) && compared(p) || later && (ts.isTemplateSpan(p) || ts.isSpreadElement(p) || ts.isSpreadAssignment(p) || ts.isExpressionStatement(p) && ts.isCallExpression(n)
        || (ts.isCallExpression(p) && p.arguments.includes(top as ts.Expression) || ts.isPropertyAssignment(p) && p.initializer === top || ts.isArrayLiteralExpression(p)) && loose());
      if (soon) found.push(line(n));
    }
    ts.forEachChild(n, look);
  };
  for (const name of files) { const file = program.getSourceFile(name); if (!file) throw new Error(`not read: ${name}`); look(file); }
  return found;
}

export function programOf(root: string, files: readonly string[]): ts.Program {
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile).config, ts.sys, root);
  return ts.createProgram([...files], { ...config.options, noEmit: true, skipLibCheck: true });
}

/** Shipped code that holds the store of the old file as if it answered at once. Every file here has a reason in the test. */
export function atOnceFiles(root: string): string[] {
  const { stdout } = Bun.spawnSync(['git', 'grep', '-lE', 'MemberStore', '--', 'src/*.ts', 'proprietary/*.ts'], { cwd: root });
  return stdout.toString().trim().split('\n').filter(file => file && !/\.test\.ts$|\.fixture\.ts$|^src\/ux-sim\//.test(file)).filter(file => {
    const code = readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    return /\bMemberStore\b|\bcreateMemberStore\(/.test(code) && !asksLater(code);
  });
}

export function memberServerFiles(root: string): string[] {
  const { stdout } = Bun.spawnSync(['git', 'grep', '-lE', "MemberServerStore|/later\\.js'|Later<", '--', 'src/*.ts', 'proprietary/*.ts', 'test/*.ts'], { cwd: root });
  return stdout.toString().trim().split('\n').filter(file => file && !/\.test\.ts$/.test(file) && asksLater(readFileSync(join(root, file), 'utf8'))).map(file => join(root, file));
}

/** The folders where a wrong yes gives away a member's rights, money or keys: every file is read, whether or not it names the member store. */
const GUARDED = ['src/nexus/members', 'src/members', 'src/kit/compute-grant', 'src/kit/agent-rights', 'src/relay', 'src/auth', 'src/oauth', 'src/secret', 'src/hitl', 'src/llm/brain-relay', 'proprietary'];
export function guardedFiles(root: string): string[] {
  const { stdout } = Bun.spawnSync(['git', 'ls-files', '--', ...GUARDED], { cwd: root });
  const own = stdout.toString().trim().split('\n').filter(file => /\.ts$/.test(file) && !/\.(?:test|d)\.ts$/.test(file)).map(file => join(root, file));
  return [...new Set([...memberServerFiles(root), ...own])];
}
