import { expect, test } from 'bun:test';
import ts from 'typescript';
import type { SuiteCase, SuiteReceipt, SuiteTarget } from './world-contract.js';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2)
  ? true
  : false;

test('the real target consumes only the independent world regression contract', async () => {
  const fields: [
    Equal<keyof SuiteCase, 'id' | 'worldFile' | 'scenarioFile' | 'baselineFile'>,
    Equal<keyof SuiteReceipt, 'pass' | 'steps' | 'eventKinds'>,
    Equal<keyof SuiteReceipt['steps'][number], 'id' | 'outcome' | 'invariant' | 'durationMs'>,
    Equal<SuiteTarget, 'sim' | 'real'>,
  ] = [true, true, true, true];
  expect(fields.every(Boolean)).toBe(true);

  const contract = await Bun.file(new URL('./world-contract.ts', import.meta.url)).text();
  const imports = ts.preProcessFile(contract, true, true);
  expect([...imports.importedFiles, ...imports.referencedFiles, ...imports.typeReferenceDirectives]).toEqual([]);

  const sandbox = await Bun.file(new URL('./real-target-sandbox.ts', import.meta.url)).text();
  const dependencies = ts.preProcessFile(sandbox, true, true).importedFiles.map(({ fileName }) => fileName);
  expect(dependencies).toContain('./world-contract.js');
  expect(dependencies).not.toContain('./world.js');
  expect(dependencies).not.toContain('../llm.js');
});

test('the regression suite imports its world-facing types from the leaf contract', async () => {
  const source = ts.createSourceFile(
    'world-regression-suite.ts',
    await Bun.file(new URL('./world-regression-suite.ts', import.meta.url)).text(),
    ts.ScriptTarget.Latest,
  );
  const imports = source.statements.filter(ts.isImportDeclaration);
  const leaf = imports.find((node) => ts.isStringLiteral(node.moduleSpecifier)
    && node.moduleSpecifier.text === './world-contract.js');
  expect(leaf?.importClause?.isTypeOnly).toBe(true);
  expect(imports.some((node) => ts.isStringLiteral(node.moduleSpecifier)
    && node.moduleSpecifier.text === './world.js')).toBe(false);
});
