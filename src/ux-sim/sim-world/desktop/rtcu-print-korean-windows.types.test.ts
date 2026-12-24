import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

test('print scene does not narrow callback-updated clicks to zero', () => {
  const file = fileURLToPath(new URL('./rtcu-print-korean-windows.ts', import.meta.url));
  const program = ts.createProgram([file], {
    noEmit: true, noResolve: true, skipLibCheck: true,
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  });
  const source = program.getSourceFile(file);
  if (!source) throw new Error(`Could not read print scene: ${file}`);
  const comparisons = program.getSemanticDiagnostics(source).filter(diagnostic => diagnostic.code === 2367);
  expect(comparisons.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))).toEqual([]);
});
