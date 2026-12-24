import { expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { loadRatchetPerTestTimeoutMs } from './always-ratchets';

/** Catch both old list shapes and plain-data one-box rows, regardless of the function's name.
 * Source snapshots carry no actions; JSX/DOM rendering existing rows is allowed.
 */
export function localListBuilders(code: string): string[] {
  if (!/\bkind\b|addressSuggestions|commandItems|filterCommands|nextAttention|rankSuggestions|buildSuggestions|buildCommandList/.test(code)) return [];
  const file = ts.createSourceFile('surface.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const failures: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const names = new Set(node.properties.map(property => property.name?.getText(file).replace(/['"]/g, '')));
      const action = node.properties.find(property => property.name?.getText(file) === 'action');
      const plainAction = action && ts.isPropertyAssignment(action) && !ts.isStringLiteral(action.initializer);
      if (names.has('kind') && ((plainAction && names.has('title')) || (names.has('url') && names.has('title')) || (names.has('href') && names.has('label')))) {
        failures.push(`local row at line ${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`);
      }
    }
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && /^(?:addressSuggestions|commandItems|filterCommands|nextAttention|rankSuggestions|buildSuggestions|buildCommandList)$/i.test(node.name.getText(file))) {
      failures.push(`local list function ${node.name.getText(file)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return failures;
}
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name) ? [path] : [];
  });
}
test('app surfaces consume one-box rows; they do not build another list', () => {
  const failures = ['apps/desktop/src', 'apps/pwa/src'].flatMap(root => files(root).flatMap(path => localListBuilders(readFileSync(path, 'utf8')).map(reason => `${path}: ${reason}`)));
  expect(failures).toEqual([]);
  expect(existsSync('apps/desktop/src/browser-suggest.ts')).toBe(false);
  expect(existsSync('apps/pwa/src/lib/desktop-command-k.ts')).toBe(false);
}, loadRatchetPerTestTimeoutMs(join(import.meta.dir, '../..'))); // The two app trees use the always-ratchet policy's file-scan budget.
test('ratchet rejects renamed builders, old row lists, and a duplicate alongside a legitimate core import', () => {
  for (const code of [
    "const rows = sites.map(x => ({url:x.url, title:x.title, kind:'history'}));",
    "function renamed() { return [{ id:'a', kind:'command', title:'A', detail:'', action:{type:'command',id:'a'} }]; }",
    "import {oneBox} from 'core'; const items = [{label:'Home',href:'/home',kind:'navigation'}];",
    'function filterCommands(items, query) { return items.filter(x => x.label.includes(query)); }',
  ]) expect(localListBuilders(code).length).toBeGreaterThan(0);
  expect(localListBuilders("const rows = oneBox(query, sources, max); rows.map(row => <li>{row.title}</li>);")).toEqual([]);
});

test('one-box production modules stay pure and cannot acquire typed-text I/O', () => {
  for (const path of files('src/one-box').filter(path => !/\.test\./.test(path))) {
    const code = readFileSync(path, 'utf8');
    expect(code).not.toMatch(/(?:from\s*|import\s*\()['"](?:node:|react|electron|fs['"]|path['"])/);
    expect(code).not.toMatch(/\b(?:fetch|setTimeout|setInterval)\s*\(|console\.(?:log|info|debug|warn)/);
  }
});
