// Focused ProcessEnv regression only; this does not replace the full project typecheck.
import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import ts from 'typescript';

function missingEnvironmentDiagnostics(removeFix: boolean): string[] {
  const testFile = resolve(import.meta.dir, 'node-verdict.test.ts');
  const implementation = resolve(import.meta.dir, 'node-verdict.ts');
  const ambient = resolve(import.meta.dir, '__focused_next_env__.d.ts');
  const options: ts.CompilerOptions = { types: ['node'], strict: true, skipLibCheck: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const getSource = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) => {
    if (name === ambient) return ts.createSourceFile(name, "declare namespace NodeJS { interface ProcessEnv { NODE_ENV: 'development' | 'production' | 'test' } }", ts.ScriptTarget.ES2022);
    const source = getSource(name, ...args);
    if (name !== testFile || !source || !removeFix) return source;
    const marker = "{ NODE_ENV: 'test', ELANOUS_GRAPH_CONTEXT: JSON.stringify(value) }";
    if (!source.text.includes(marker)) throw new Error('NODE_ENV fixture marker missing');
    return ts.createSourceFile(name, source.text.replace(marker, '{ ELANOUS_GRAPH_CONTEXT: JSON.stringify(value) }'), ts.ScriptTarget.ES2022);
  };
  host.resolveModuleNames = (names, containing) => names.map(name => {
    const result = ts.resolveModuleName(name, containing, options, host).resolvedModule;
    return result && (containing.includes('/node_modules/') || resolve(result.resolvedFileName) === implementation) ? result : undefined;
  });
  const program = ts.createProgram([testFile, ambient], options, host);
  const source = program.getSourceFile(testFile);
  if (!source || !program.getSourceFile(implementation)) throw new Error('node verdict test or implementation missing');
  return program.getSemanticDiagnostics(source).filter(d => d.code === 2345 || d.code === 2741).map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
}

test('node verdict environment fixture satisfies the required NODE_ENV type', () => {
  expect(missingEnvironmentDiagnostics(false)).toEqual([]);
}, 30000);

test('removing NODE_ENV from node verdict fixture causes a type error', () => {
  const diagnostics = missingEnvironmentDiagnostics(true);
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toContain('TS2345:');
  expect(diagnostics[0]).toContain("Property 'NODE_ENV' is missing");
}, 30000);
