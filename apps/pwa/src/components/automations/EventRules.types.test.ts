import { expect, test } from 'bun:test';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

test('EventRules has no duplicate identifiers after the import is moved', () => {
  const file = fileURLToPath(new URL('./EventRules.tsx', import.meta.url));
  const program = ts.createProgram([file], { noResolve: true, noLib: true, jsx: ts.JsxEmit.Preserve });
  const duplicates = program.getSemanticDiagnostics().filter((diagnostic) => diagnostic.code === 2300);
  expect(duplicates.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))).toEqual([]);
});
