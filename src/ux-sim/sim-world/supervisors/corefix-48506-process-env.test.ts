import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import ts from 'typescript';
import { reportedTypeDiagnostics } from './goal-main-types-f98747276b62-proof.js';

test('mission child environment satisfies the Next ProcessEnv contract', () => {
  const file = resolve(import.meta.dir, 'COREFIX-48506.ts');
  const spawn = resolve(import.meta.dir, '../../../instance/spawn-elanous.ts');
  const ambient = resolve(import.meta.dir, '__next_process_env__.d.ts');
  const options: ts.CompilerOptions = { types: ['node'], strict: true, skipLibCheck: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const getSource = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) => name === ambient
    ? ts.createSourceFile(name, "declare namespace NodeJS { interface ProcessEnv { NODE_ENV: 'development' | 'production' | 'test' } }", ts.ScriptTarget.ES2022)
    : getSource(name, ...args);
  host.resolveModuleNames = (names, containing) => names.map(name => {
    const result = ts.resolveModuleName(name, containing, options, host).resolvedModule;
    return result && (containing.includes('/node_modules/') || resolve(result.resolvedFileName) === spawn) ? result : undefined;
  });
  const program = ts.createProgram([file, ambient], options, host);
  const source = program.getSourceFile(file);
  expect(source).toBeDefined();
  expect(program.getSourceFile(spawn)).toBeDefined();
  const errors = program.getSemanticDiagnostics(source!).filter(d => d.code === 2322);
  expect(errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '))).toEqual([]);
  const missingEnv = program.getSemanticDiagnostics(source!).filter(d => d.code === 2741);
  expect(missingEnv.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '))).toEqual([]);
});

test('the Next environment check rejects the original widened NODE_ENV', () => {
  const file = resolve(import.meta.dir, 'COREFIX-48506.ts');
  const spawn = resolve(import.meta.dir, '../../../instance/spawn-elanous.ts');
  const ambient = resolve(import.meta.dir, '__next_process_env__.d.ts');
  const options: ts.CompilerOptions = { types: ['node'], strict: true, skipLibCheck: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const getSource = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) => {
    if (name === ambient) return ts.createSourceFile(name, "declare namespace NodeJS { interface ProcessEnv { NODE_ENV: 'development' | 'production' | 'test' } }", ts.ScriptTarget.ES2022);
    const source = getSource(name, ...args);
    if (name !== file || !source) return source;
    const marker = 'const env: NodeJS.ProcessEnv = { ...process.env, HOME:';
    if (!source.text.includes(marker)) throw new Error('The mission environment annotation was not found');
    return ts.createSourceFile(name, source.text.replace(marker, 'const env = { ...process.env, HOME:'), ts.ScriptTarget.ES2022);
  };
  host.resolveModuleNames = (names, containing) => names.map(name => {
    const result = ts.resolveModuleName(name, containing, options, host).resolvedModule;
    return result && (containing.includes('/node_modules/') || resolve(result.resolvedFileName) === spawn) ? result : undefined;
  });
  const program = ts.createProgram([file, ambient], options, host);
  const source = program.getSourceFile(file);
  expect(source).toBeDefined();
  expect(program.getSourceFile(spawn)).toBeDefined();
  const errors = program.getSemanticDiagnostics(source!).filter(d => d.code === 2322).map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '));
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain("Types of property 'NODE_ENV' are incompatible");
});

test('the mission environment rejects a NODE_ENV outside the Next union', () => {
  const file = resolve(import.meta.dir, 'COREFIX-48506.ts');
  const ambient = resolve(import.meta.dir, '__next_process_env__.d.ts');
  const options: ts.CompilerOptions = { types: ['node'], strict: true, skipLibCheck: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const getSource = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) => {
    if (name === ambient) return ts.createSourceFile(name, "declare namespace NodeJS { interface ProcessEnv { NODE_ENV: 'development' | 'production' | 'test' } }", ts.ScriptTarget.ES2022);
    const source = getSource(name, ...args);
    if (name !== file || !source) return source;
    const marker = "NODE_ENV: 'production'";
    if (!source.text.includes(marker)) throw new Error('The mission NODE_ENV was not found');
    return ts.createSourceFile(name, source.text.replace(marker, "NODE_ENV: 'staging'"), ts.ScriptTarget.ES2022);
  };
  host.resolveModuleNames = (names, containing) => names.map(name => {
    const result = ts.resolveModuleName(name, containing, options, host).resolvedModule;
    return result && containing.includes('/node_modules/') ? result : undefined;
  });
  const program = ts.createProgram([file, ambient], options, host);
  const source = program.getSourceFile(file);
  expect(source).toBeDefined();
  const errors = program.getSemanticDiagnostics(source!).filter(d => d.code === 2322).map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '));
  expect(errors.some(error => error.includes("staging"))).toBe(true);
});

test('the shipped type proof rejects a missing NODE_ENV in the mission environment', () => {
  const file = resolve(import.meta.dir, 'COREFIX-48506.ts');
  const readFile = ts.sys.readFile;
  let replaced = false;
  ts.sys.readFile = (name, encoding) => {
    const text = readFile(name, encoding);
    if (resolve(name) !== file || !text) return text;
    const marker = 'const env: NodeJS.ProcessEnv = { ...process.env, HOME:';
    if (!text.includes(marker)) throw new Error('The mission environment annotation was not found');
    replaced = true;
    return text.replace(marker, 'const broken: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env)); const env: NodeJS.ProcessEnv = { ...process.env, HOME:');
  };
  try {
    const diagnostics = reportedTypeDiagnostics();
    expect(replaced).toBe(true);
    expect(diagnostics.some(error => error.includes('COREFIX-48506.ts: TS2741'))).toBe(true);
  } finally {
    ts.sys.readFile = readFile;
  }
}, 30000);
