import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

test('gate environment accepts empty maps even with Next ProcessEnv augmentation', () => {
  const source = ts.createSourceFile('gate.ts', readFileSync(new URL('./ci-typecheck-changed.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  const gate = source.statements.find((node): node is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(node) && node.name.text === 'GateIo');
  const plan = source.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'planRootCheck');
  if (!gate || !plan || !ts.isTypeLiteralNode(gate.type)) throw new Error('gate declarations missing');
  const propertyType = (members: ts.NodeArray<ts.TypeElement>) => {
    const env = members.find((node): node is ts.PropertySignature => ts.isPropertySignature(node) && node.name.getText(source) === 'env');
    if (!env?.type) throw new Error('environment type missing');
    return env.type.getText(source);
  };
  const planType = plan.parameters[0]?.type;
  if (!planType || !ts.isTypeLiteralNode(planType)) throw new Error('plan declaration missing');
  const text = `declare namespace NodeJS { interface ProcessEnv { [key: string]: string | undefined; NODE_ENV: 'development' | 'production' | 'test' } }\nconst gate: ${propertyType(gate.type.members)} = {};\nconst plan: ${propertyType(planType.members)} = {};\n`;
  const file = '/virtual/61970-env.ts';
  const options: ts.CompilerOptions = { noEmit: true, skipLibCheck: true, types: [], strict: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) => name === file ? ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true) : getSourceFile(name, ...args);
  const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([file], options, host));
  expect(diagnostics.map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`)).toEqual([]);
});
