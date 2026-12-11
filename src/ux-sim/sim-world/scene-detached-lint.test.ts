// SIM-DETACHED-LINT: a sim scene that spawns a detached child must go through the runner's registration door
// (`spawnSceneChild` / `registerSceneChild` in scene-children.ts) — otherwise a killed runner leaves it orphaned
// (12-10 msb1: 275 orphan sidecars · load 80~160). Static check over src/ux-sim/sim-world (tests excluded).
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const ROOT = resolve(import.meta.dir);
const REPO = resolve(ROOT, '../../..');
const EXEMPT = new Set(['src/ux-sim/sim-world/scene-children.ts']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(?:ts|mts|mjs|js)$/u.test(name) && !/\.test\.ts$/u.test(name)) out.push(p);
  }
  return out;
}

export function detachedWithoutDoor(text: string): boolean {
  const source = ts.createSourceFile('scene.ts', text, ts.ScriptTarget.Latest, true);
  let bad = false;
  const spawnAliases = new Set<string>();
  const spawnNamespaces = new Set<string>();
  const registrationNames = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings) && /^(?:node:)?child_process$/u.test(statement.moduleSpecifier.text)) spawnNamespaces.add(bindings.name.text);
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const item of bindings.elements) {
      const original = (item.propertyName ?? item.name).text;
      if (/^(?:node:)?child_process$/u.test(statement.moduleSpecifier.text) && /^spawn(?:Sync)?$/u.test(original)) spawnAliases.add(item.name.text);
      if (/(?:^|\/)scene-children(?:\.[cm]?[jt]s)?$/u.test(statement.moduleSpecifier.text) && original === 'registerSceneChild') registrationNames.add(item.name.text);
    }
  }
  function localSpawn(node: ts.Node): boolean {
    for (let scope: ts.Node | undefined = node.parent; scope; scope = scope.parent) {
      if ((ts.isBlock(scope) || ts.isSourceFile(scope)) && scope.statements.some(
        (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === 'spawn',
      )) return true;
    }
    return false;
  }
  function potentiallyDetached(expr: ts.Expression): boolean {
    if (ts.isParenthesizedExpression(expr)) return potentiallyDetached(expr.expression);
    if (ts.isConditionalExpression(expr)) return potentiallyDetached(expr.whenTrue) || potentiallyDetached(expr.whenFalse);
    if (!ts.isObjectLiteralExpression(expr)) return true;
    return expr.properties.some((p) => ts.isSpreadAssignment(p) ? potentiallyDetached(p.expression) :
      (ts.isShorthandPropertyAssignment(p) && p.name.text === 'detached') ||
      (ts.isPropertyAssignment(p) && (ts.isComputedPropertyName(p.name) ? !ts.isStringLiteral(p.name.expression) || p.name.expression.text === 'detached' : p.name.getText(source).replace(/['\"]/g, '') === 'detached') && p.initializer.kind !== ts.SyntaxKind.FalseKeyword));
  }
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && ((/^(?:spawn(?:Sync)?|Bun\.spawn(?:Sync)?|(?:child_process|childProcess)\.spawn(?:Sync)?)$/u.test(node.expression.getText(source)) && !(node.expression.getText(source) === 'spawn' && localSpawn(node) && !spawnAliases.has('spawn'))) || spawnAliases.has(node.expression.getText(source)) || (ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && spawnNamespaces.has(node.expression.expression.text) && /^spawn(?:Sync)?$/u.test(node.expression.name.text)))) {
      const options = node.arguments.length >= 3 ? node.arguments[2] : node.arguments.length === 1 && /^Bun\.spawn(?:Sync)?$/u.test(node.expression.getText(source)) ? node.arguments[0] : node.arguments[1];
      if (options && !ts.isArrayLiteralExpression(options) && !ts.isStringLiteral(options)) {
        // Unknown expressions and spreads are conservatively considered potentially detached.
        const detached = potentiallyDetached(options);
        if (detached) {
          // Only an immediately following registration of this exact child is accepted.
          const declaration = node.parent;
          const statement = declaration?.parent?.parent;
          const block = statement?.parent;
          let registered = false;
          if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && statement && ts.isVariableStatement(statement) && block && (ts.isBlock(block) || ts.isSourceFile(block))) {
            const statements = block.statements;
            const next = statements[statements.indexOf(statement) + 1];
            if (next && ts.isExpressionStatement(next) && ts.isCallExpression(next.expression)) {
              const call = next.expression;
              const arg = call.arguments[0];
              const name = call.expression.getText(source);
              // Reject any file that rebinds the imported name, including nested shadowing.
              let shadowed = false;
              const checkBinding = (n: ts.Node): void => {
                if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name && ts.isIdentifier(n.name) && n.name.text === name) shadowed = true;
                ts.forEachChild(n, checkBinding);
              };
              checkBinding(source);
              registered = registrationNames.has(name) && !shadowed && !!arg && ts.isPropertyAccessExpression(arg) && arg.name.text === 'pid' && arg.expression.getText(source) === declaration.name.text;
            }
          }
          if (!registered) bad = true;
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return bad;
}

test('lint rule: a detached spawn without the door is caught · with the door or detached:false is fine', () => {
  expect(detachedWithoutDoor("spawn(x, [], { detached: true, stdio: 'ignore' })")).toBe(true);
  expect(detachedWithoutDoor('const detached = true; spawn(x, [], { stdio, detached })')).toBe(true);
  expect(detachedWithoutDoor("import { registerSceneChild } from './scene-children'; const c = spawn(x, [], { detached: true }); registerSceneChild(c.pid)")).toBe(false);
  expect(detachedWithoutDoor("spawn(x, { detached: true })")).toBe(true);
  expect(detachedWithoutDoor("const opts = { detached: true }; spawn(x, [], opts)")).toBe(true);
  expect(detachedWithoutDoor("import { opts } from './config'; spawn(x, [], opts)")).toBe(true);
  expect(detachedWithoutDoor("import { opts } from './config'; spawn(x, [], { ...opts })")).toBe(true);
  expect(detachedWithoutDoor("import { opts } from './config'; import { registerSceneChild } from './scene-children'; const c = spawn(x, [], opts); registerSceneChild(c.pid)")).toBe(false);
  expect(detachedWithoutDoor("const opts = { detached: true }; spawn(x, [], { ...opts })")).toBe(true);
  expect(detachedWithoutDoor("import { spawn as launch } from 'node:child_process'; launch(x, [], { detached: true })")).toBe(true);
  expect(detachedWithoutDoor("import * as cp from 'node:child_process'; cp.spawn(x, [], { detached: true })")).toBe(true);
  expect(detachedWithoutDoor("spawn(x, [], { ['detached']: true })")).toBe(true);
  expect(detachedWithoutDoor("spawn(x, [], { [key]: true })")).toBe(true);
  expect(detachedWithoutDoor("const registerSceneChild = () => {}; const c = spawn(x, [], { detached: true }); registerSceneChild(c.pid)")).toBe(true);
  expect(detachedWithoutDoor("import { registerSceneChild } from './scene-children'; function f(registerSceneChild) { const c = spawn(x, [], { detached: true }); registerSceneChild(c.pid) }")).toBe(true);
  expect(detachedWithoutDoor("spawn(x, [], { detached: true }); registerSceneChild(c.pid)")).toBe(true);
  expect(detachedWithoutDoor("import { registerSceneChild } from './scene-children'; spawn(x, [], { detached: true })")).toBe(true);
  expect(detachedWithoutDoor("const a = spawn(x, [], { detached: true }); registerSceneChild(a.pid); const b = spawn(x, [], { detached: true })")).toBe(true);
  expect(detachedWithoutDoor("const a = spawn(x, [], { detached: true }); registerSceneChild(b.pid)")).toBe(true);
  expect(detachedWithoutDoor("const s = 'detached: true'; // spawn(x, [], { detached: true })")).toBe(false);
  expect(detachedWithoutDoor("spawnSceneChild(x, [], { stdio: 'ignore' })")).toBe(false);
  expect(detachedWithoutDoor("function spawn(prompt, rounds, callback) {} spawn('x', [], callback)")).toBe(false);
  expect(detachedWithoutDoor("function helper() { function spawn() {} spawn('x', [], opts) } spawn('x', [], { detached: true })")).toBe(true);
  expect(detachedWithoutDoor("function helper() { function spawn() {} } function run() { spawn('x', [], { detached: true }) }")).toBe(true);
  expect(detachedWithoutDoor("function helper() { function spawn() {} spawn('x', [], { detached: true }) }")).toBe(false);
  expect(detachedWithoutDoor("spawn(x, [], { ...(cwd ? { cwd } : {}) })")).toBe(false);
  expect(detachedWithoutDoor("spawn(x, [], { ...(flag ? { detached: true } : {}) })")).toBe(true);
  expect(detachedWithoutDoor("spawn(x, [], { detached: false })")).toBe(false);
  expect(detachedWithoutDoor("Bun.spawn({ cmd: ['x'], detached: true })")).toBe(true);
  expect(detachedWithoutDoor("Bun.spawn({ cmd: ['x'], detached: false })")).toBe(false);
  expect(detachedWithoutDoor('// boots real detached inner sidecars')).toBe(false);
});

test('every sim-world scene that spawns detached registers it with the runner (no allow-list)', () => {
  const offenders = walk(ROOT)
    .map((p) => relative(REPO, p))
    .filter((rel) => !EXEMPT.has(rel) && detachedWithoutDoor(readFileSync(join(REPO, rel), 'utf8')));
  expect(offenders).toEqual([]);
}, 30_000);
