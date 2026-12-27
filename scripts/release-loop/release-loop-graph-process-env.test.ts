// Focused diagnostic: the typed runBash callback's spawnSync environment, not the whole release graph.
import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import ts from 'typescript';

function spawnDiagnostics(): string[] {
  const file = resolve(import.meta.dir, 'release-loop-graph.test.ts');
  const ambient = resolve(import.meta.dir, '__focused_next_env__.d.ts');
  const options: ts.CompilerOptions = { types: ['node'], strict: true, skipLibCheck: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const getSource = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) => name === ambient
    ? ts.createSourceFile(name, "declare namespace NodeJS { interface ProcessEnv { NODE_ENV: 'development' | 'production' | 'test' } }", ts.ScriptTarget.ES2022)
    : getSource(name, ...args);
  host.resolveModuleNames = (names, containing) => names.map(name => {
    const result = ts.resolveModuleName(name, containing, options, host).resolvedModule;
    return result && containing.includes('/node_modules/') ? result : undefined;
  });
  const program = ts.createProgram([file, ambient], options, host);
  const source = program.getSourceFile(file);
  if (!source) throw new Error('release graph test missing');
  return program.getSemanticDiagnostics(source).filter(d => d.code === 2769).map(d => {
    const line = d.start === undefined ? 0 : source.getLineAndCharacterOfPosition(d.start).line + 1;
    return `${line}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;
  });
}

test('release graph spawnSync environments satisfy the node declarations', () => {
  expect(spawnDiagnostics()).toEqual([]);
}, 30000);
