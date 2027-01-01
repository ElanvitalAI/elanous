import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

test('EventRules is a client component before any imports', () => {
  const source = readFileSync(new URL('./EventRules.tsx', import.meta.url), 'utf8');
  const file = ts.createSourceFile('EventRules.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const first = file.statements[0];
  expect(first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text).toBe('use client');
});

test('EventRules imports moreParts exactly once after merging changes', () => {
  const source = readFileSync(new URL('./EventRules.tsx', import.meta.url), 'utf8');
  const file = ts.createSourceFile('EventRules.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imports = file.statements.filter(statement => ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === './more');
  expect(imports).toHaveLength(1);
});
