import ts from 'typescript';
/** Follow local aliases too: const ROOT = resolve(import.meta.dir, '../..'); join(ROOT, 'graphs', 'policies'). */
export function moduleRelativePolicies(source: string): string[] {
  // A matching string literal must spell "policies", unless it uses an escape.
  // Most source files contain neither, so avoid parsing them altogether.
  if (!source.includes('policies') && !source.includes('\\')) return [];
  // Most installed files cannot contain a hit. Keep the parser as the source of truth,
  // but avoid constructing an AST when one of its required textual markers is absent.
  if (!source.includes('\\')) {
    if (!source.includes('import.meta') || !source.includes('graphs') || !source.includes('policies')) return [];
  }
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
