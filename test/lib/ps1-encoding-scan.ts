import ts from 'typescript';

export const PS1_SCAN_ROOTS = ['src', 'apps/desktop/src', 'apps/desktop/scripts', 'scripts'] as const;

export function isPs1ScanExcluded(file: string): boolean {
  const normalized = file.replaceAll('\\', '/');
  return normalized.includes('.test.')
    || normalized.startsWith('src/ux-sim/')
    || /\.(?:scene|sim)\.[cm]?[jt]sx?$/.test(normalized);
}

export function isPs1ScanTarget(file: string): boolean {
  const normalized = file.replaceAll('\\', '/');
  return PS1_SCAN_ROOTS.some(prefix => normalized.startsWith(`${prefix}/`))
    && /\.[cm]?[jt]sx?$/.test(normalized)
    && !isPs1ScanExcluded(normalized);
}

// Paths may travel through aliases. Review every raw call in a file mentioning .ps1.
export function unguardedLines(source: string, file = 'input.ts'): number[] {
  if (!/\.ps1/i.test(source) || !/\b(?:writeFileSync|appendFileSync|writeFile|Bun)\b/.test(source)) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const lineAt = (pos: number) => tree.getLineAndCharacterOfPosition(pos).line + 1;
  const allowed = new Set<number>();
  const writes: number[] = [];

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text
        : ts.isIdentifier(callee) ? callee.text : '';
      if (['writeFileSync', 'appendFileSync', 'writeFile'].includes(name)
        || (name === 'write' && ts.isPropertyAccessExpression(callee) && callee.expression.getText(tree) === 'Bun')) {
        writes.push(lineAt(callee.getStart(tree)));
      }
    }
    // Inspect token trivia so a string containing the annotation cannot authorize a write.
    if (ts.isToken(node)) {
      const leading = ts.getLeadingCommentRanges(source, node.pos) ?? [];
      const trailing = ts.getTrailingCommentRanges(source, node.pos) ?? [];
      for (const range of [...leading, ...trailing]) {
        if (/^\/\/ ps1-encoding: not-ps1\s+\S/.test(source.slice(range.pos, range.end))) {
          allowed.add(lineAt(range.pos));
        }
      }
    } else {
      node.getChildren(tree).forEach(visit);
    }
  }
  visit(tree);
  return writes.filter(line => !allowed.has(line) && !allowed.has(line - 1));
}

export function findUnguardedPs1Writers(files: readonly string[], readFile: (file: string) => string): string[] {
  return files
    .filter(isPs1ScanTarget)
    .flatMap(file => unguardedLines(readFile(file), file).map(line => `${file}:${line}`));
}
