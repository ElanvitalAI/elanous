import { expect, test } from 'bun:test';
import ts from 'typescript';
import { resolve } from 'node:path';

test('ACP screen request sites are type checked at the real server entrance', () => {
  const file = resolve(import.meta.dir, 'server.ts');
  const program = ts.createProgram([file], { noEmit: true, noResolve: true, skipLibCheck: true, target: ts.ScriptTarget.ESNext });
  const source = program.getSourceFile(file);
  expect(source).toBeDefined();
  const siteReads: ts.PropertyAccessExpression[] = [];
  function visit(node: ts.Node): void {
    if (ts.isPropertyAccessExpression(node) && node.expression.getText(source) === "p" && node.name.text === "sites") siteReads.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source!);
  expect(siteReads.some(node => node.name.text === "sites")).toBe(true);
  const diagnostics = program.getSemanticDiagnostics(source).filter(diagnostic => {
    if (diagnostic.code !== 2339 || diagnostic.start === undefined) return false;
    const line = source!.getLineAndCharacterOfPosition(diagnostic.start).line;
    const start = source!.getPositionOfLineAndCharacter(line, 0);
    const end = source!.getLineEndOfPosition(start);
    return source!.text.slice(start, end).includes('p.sites');
  });
  expect(diagnostics.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))).toEqual([]);
});
