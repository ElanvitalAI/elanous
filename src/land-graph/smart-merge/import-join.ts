import ts from 'typescript';
import { SENSITIVE } from './named-lines.js';

const sensitive = /(?:auth|permi|access|role|privilege|security|secret|token|credential|password|money|payment|billing|price|delete|delet|remov)/i;

/** Join duplicates, or prefer a binding main actually imported when types will check the result. */
export function joinImports(path: string, text: string, main = '', allowDifferentModules = false): { text: string; names: string[]; collisions?: string[] } {
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return { text, names: [] };
  const kind = /\.tsx$/i.test(path) ? ts.ScriptKind.TSX : /\.jsx$/i.test(path) ? ts.ScriptKind.JSX : /\.[cm]?js$/i.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  type Item = { key: string; name: string; value: boolean; node: ts.ImportSpecifier | ts.ExportSpecifier };
  const statements: Array<{ node: ts.ImportDeclaration | ts.ExportDeclaration; items: Item[] }> = [];
  for (const node of file.statements) {
    if (ts.isImportDeclaration(node) && !node.attributes && ts.isStringLiteral(node.moduleSpecifier) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
      const module = node.moduleSpecifier.text;
      const items = node.importClause.namedBindings.elements.map(spec => ({ key: `i\0${module}\0${spec.propertyName?.text ?? spec.name.text}\0${spec.name.text}`, name: spec.name.text, value: !node.importClause!.isTypeOnly && !spec.isTypeOnly, node: spec }));
      statements.push({ node, items });
    } else if (ts.isExportDeclaration(node) && !node.attributes && node.exportClause && ts.isNamedExports(node.exportClause) && (!node.moduleSpecifier || ts.isStringLiteral(node.moduleSpecifier))) {
      const module = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : '';
      const items = node.exportClause.elements.map(spec => ({ key: `e\0${module}\0${spec.propertyName?.text ?? spec.name.text}\0${spec.name.text}`, name: spec.name.text, value: !node.isTypeOnly && !spec.isTypeOnly, node: spec }));
      statements.push({ node, items });
    }
  }
  // Do not rewrite a statement containing comments: a printer could discard or relocate them.
  const eligible = statements.filter(({ node }) => !/\/\*|\/\//.test(text.slice(node.getStart(file), node.end)) && !sensitive.test(text.slice(node.getStart(file), node.end)) && !SENSITIVE.test(text.slice(node.getStart(file), node.end)));
  const mainFile = ts.createSourceFile(path, main, ts.ScriptTarget.Latest, true, kind);
  const preferred = new Map<string, Set<string>>();
  for (const node of mainFile.statements) if (ts.isImportDeclaration(node) && !node.attributes && ts.isStringLiteral(node.moduleSpecifier) && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
    for (const spec of node.importClause.namedBindings.elements) {
      const key = `i\0${node.moduleSpecifier.text}\0${spec.propertyName?.text ?? spec.name.text}\0${spec.name.text}`;
      const keys = preferred.get(spec.name.text) ?? new Set<string>(); keys.add(key); preferred.set(spec.name.text, keys);
    }
  }
  // Exported names occupy one namespace even when one declaration is a re-export.
  // Prefer main's exact export only when the result will be type checked.
  const mainExports = new Set<string>();
  for (const node of mainFile.statements) if (ts.isExportDeclaration(node) && !node.attributes && node.exportClause && ts.isNamedExports(node.exportClause) && (!node.moduleSpecifier || ts.isStringLiteral(node.moduleSpecifier))) {
    const module = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : '';
    for (const spec of node.exportClause.elements) mainExports.add(`e\0${module}\0${spec.propertyName?.text ?? spec.name.text}\0${spec.name.text}`);
  }
  const byName = new Map<string, Item[]>();
  for (const { items } of eligible) for (const item of items) if (item.key.startsWith('i\0')) byName.set(item.name, [...(byName.get(item.name) ?? []), item]);
  const reject = new Set<Item>(), collisions = new Set<string>();
  if (allowDifferentModules) for (const [name, items] of byName) {
    const keys = new Set(items.map(i => i.key)); const mainKeys = preferred.get(name);
    if (keys.size < 2 || mainKeys?.size !== 1) continue;
    const mainKey = [...mainKeys][0]!, mainModule = mainKey.split('\0')[1];
    if (!keys.has(mainKey) || [...keys].some(key => key !== mainKey && key.split('\0')[1] === mainModule)) continue;
    for (const item of items) if (item.key !== mainKey) { reject.add(item); collisions.add(name); }
  }
  if (allowDifferentModules) {
    const exportsByName = new Map<string, Item[]>();
    for (const { items } of eligible) for (const item of items) if (item.key.startsWith('e\0')) exportsByName.set(item.name, [...(exportsByName.get(item.name) ?? []), item]);
    for (const [name, items] of exportsByName) {
      const keys = new Set(items.map(i => i.key));
      const preferredKeys = [...keys].filter(key => mainExports.has(key));
      if (keys.size < 2 || preferredKeys.length !== 1) continue;
      for (const item of items) if (item.key !== preferredKeys[0]) { reject.add(item); collisions.add(name); }
    }
  }
  const chosen = new Map<string, Item>();
  for (const { items } of eligible) for (const item of items) {
    const old = chosen.get(item.key);
    if (!old || (!old.value && item.value)) chosen.set(item.key, item);
  }
  const printer = ts.createPrinter();
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const names = new Set<string>();
  for (const { node, items } of eligible) {
    const keep = items.filter(item => !reject.has(item) && chosen.get(item.key) === item);
    if (keep.length === items.length) continue;
    for (const item of items) if (reject.has(item) || chosen.get(item.key) !== item) names.add(item.name);
    let updated: ts.Statement;
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause!;
      // Preserve module evaluation if the last value binding is removed.
      if (!keep.length && !clause.name && !clause.isTypeOnly) updated = ts.factory.updateImportDeclaration(node, node.modifiers, undefined, node.moduleSpecifier, node.attributes);
      else if (!keep.length && !clause.name) { edits.push({ start: node.getStart(file), end: node.end, text: '' }); continue; }
      else updated = ts.factory.updateImportDeclaration(node, node.modifiers, ts.factory.updateImportClause(clause, clause.isTypeOnly, clause.name, keep.length ? ts.factory.updateNamedImports(clause.namedBindings as ts.NamedImports, keep.map(i => i.node as ts.ImportSpecifier)) : undefined), node.moduleSpecifier, node.attributes);
    } else {
      updated = ts.factory.updateExportDeclaration(node, node.modifiers, node.isTypeOnly, ts.factory.updateNamedExports(node.exportClause as ts.NamedExports, keep.map(i => i.node as ts.ExportSpecifier)), node.moduleSpecifier, node.attributes);
    }
    edits.push({ start: node.getStart(file), end: node.end, text: printer.printNode(ts.EmitHint.Unspecified, updated, file) });
  }
  for (const edit of edits.reverse()) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  return { text, names: [...names], collisions: [...collisions] };
}

/** Detect an imported function whose old definition the branch changed. */
export function movedFunction(path: string, base: string, branch: string, main: string, answer: string): string | undefined {
  if (!/\.[cm]?[jt]sx?$/i.test(path)) return;
  const parse = (text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, /\.tsx$/i.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const functions = (file: ts.SourceFile) => new Map(file.statements.filter(ts.isFunctionDeclaration).filter(n => n.name && n.body).map(n => [n.name!.text, n.getText(file)]));
  const before = functions(parse(base)), own = functions(parse(branch)), mainFile = parse(main), after = functions(mainFile), result = parse(answer);
  for (const node of mainFile.statements) if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith('.') && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
    for (const spec of node.importClause.namedBindings.elements) {
      const name = spec.name.text;
      if (sensitive.test(name) || SENSITIVE.test(name) || !before.has(name) || !own.has(name) || own.get(name) === before.get(name) || after.has(name)) continue;
      const hasImport = result.statements.some(s => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === (node.moduleSpecifier as ts.StringLiteral).text && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings) && s.importClause.namedBindings.elements.some(e => e.name.text === name));
      if (hasImport) return `main moved this function ${name} to ${node.moduleSpecifier.text}; the branch's change to it belongs there`;
    }
  }
}
