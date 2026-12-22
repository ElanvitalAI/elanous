import ts from 'typescript';
/** Follow local aliases too: const ROOT = resolve(import.meta.dir, '../..'); join(ROOT, 'graphs', 'policies'). */
export function moduleRelativePolicies(source: string): string[] {
  const file = ts.createSourceFile('scan.ts', source, ts.ScriptTarget.Latest, true);
  const aliases = new Map<string, ts.Expression>();
  const collect = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) aliases.set(n.name.text, n.initializer);
    ts.forEachChild(n, collect);
  };
  collect(file);
  const moduleBased = (n: ts.Node, seen = new Set<string>()): boolean => {
    if (ts.isPropertyAccessExpression(n) && /^import\.meta\.(dir|url)$/.test(n.getText(file))) return true;
    if (ts.isIdentifier(n) && aliases.has(n.text) && !seen.has(n.text)) {
      return moduleBased(aliases.get(n.text)!, new Set([...seen, n.text]));
    }
    return ts.forEachChild(n, child => moduleBased(child, seen) || undefined) === true;
  };
  const hits = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const args = n.arguments ?? [];
      const literals = [...args].filter(ts.isStringLiteralLike).map(a => a.text);
      if ((literals.some(s => s.includes('graphs/policies')) || (literals.includes('graphs') && literals.includes('policies')))
        && args.some(a => moduleBased(a))) hits.add(n.getText(file).replace(/\s+/g, ' '));
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return [...hits].sort();
}
