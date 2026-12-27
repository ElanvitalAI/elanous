import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

/** Return violations for one surface source; resolution is relative to the source file, not its text. */
export function browserSurfaceImportViolations(file: string, source: string, browserRoot: string): string[] {
  const surfaceRoot = resolve(browserRoot, 'surfaces');
  const featureRoot = resolve(browserRoot, 'features');
  const inside = (root: string, path: string) => { const rel = relative(root, path); return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep); };
  if (!inside(surfaceRoot, resolve(file))) return [];
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];
  const check = (node: ts.Node | undefined) => {
    if (!node || !ts.isStringLiteralLike(node)) return;
    const specifier = node.text;
    if ((specifier.startsWith('.') || specifier.startsWith('/')) && inside(featureRoot, resolve(dirname(file), specifier))) {
      violations.push(`surface must not import feature: ${specifier}`);
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) check(node.moduleSpecifier);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) check(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return violations;
}

if (import.meta.main) {
  const { readdirSync, readFileSync } = await import('node:fs');
  const browserRoot = resolve('apps/desktop/src/browser');
  const surfaceRoot = resolve(browserRoot, 'surfaces');
  let failed = false;
  function scan(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) scan(path);
      else if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name)) {
        for (const violation of browserSurfaceImportViolations(path, readFileSync(path, 'utf8'), browserRoot)) {
          console.error(`${relative(process.cwd(), path)}: ${violation}`);
          failed = true;
        }
      }
    }
  }
  scan(surfaceRoot);
  if (failed) process.exitCode = 1;
}
