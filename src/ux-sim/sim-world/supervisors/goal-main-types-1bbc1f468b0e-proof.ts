import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-1BBC1F468B0E-PROOF',
  title: 'TypeScript imports conform to compiler settings',
  async run(ctx) {
    {
    const target = 'src/graph-v2/same-engine-input.operations.test.ts';
    for (const file of ['tsconfig.json', target, 'src/graph-v2/from-old-form.ts', 'src/graph-v2/same-engine-input.ts']) {
      const dest = join(ctx.universeRoot, file);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, file === target ? readFileSync(resolve(import.meta.dir, '../../../..', file), 'utf8') : ctx.readProduct(file));
    }
    const configFile = ts.readConfigFile(join(ctx.universeRoot, 'tsconfig.json'), ts.sys.readFile);
    if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
    const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ctx.universeRoot);
    if (config.errors.length) throw new Error(config.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'));
    // Only this file's TS5097 diagnostics are in scope; stub transitive sources to avoid a whole-repo typecheck.
    const options = { ...config.options, noEmit: true, noLib: true, types: [] };
    const host = ts.createCompilerHost(options);
    const getSourceFile = host.getSourceFile.bind(host);
    const targetPath = join(ctx.universeRoot, target);
    host.getSourceFile = (name, languageVersion, ...rest) => name === targetPath
      ? getSourceFile(name, languageVersion, ...rest)
      : name.startsWith(join(ctx.universeRoot, 'src/graph-v2/'))
        ? ts.createSourceFile(name, '', languageVersion)
        : undefined;
    const program = ts.createProgram([targetPath], options, host);
    const source = program.getSourceFile(targetPath);
    if (!source) throw new Error('target source could not be read');
    const diagnostics = program.getSemanticDiagnostics(source).filter(d => d.code === 5097)
      .map(d => `TS${d.code} line ${source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    ctx.recorder.event('typescript-diagnostics', { diagnostics });
    if (diagnostics.length !== 0) return simWorldFailure(`expected no TS5097 diagnostics; observed ${diagnostics.join('; ')}`);
    }
    {
    const file = resolve('src/graph-v2/same-engine-input.operations.test.ts');
    const config = ts.readConfigFile(resolve('tsconfig.json'), ts.sys.readFile);
    if (config.error) return { ok: false, reason: 'tsconfig unreadable', diff: ts.flattenDiagnosticMessageText(config.error.messageText, '\n') };
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
    if (parsed.errors.length) return { ok: false, reason: 'tsconfig invalid', diff: ts.flattenDiagnosticMessageText(parsed.errors[0].messageText, '\n') };
    // Only dependencies are faked: the compiler still reads the actual operations test and project options.
    const options: ts.CompilerOptions = { ...parsed.options, noLib: true, types: [] };
    const fake = resolve(ctx.universeRoot, 'dependency.ts');
    const host = ts.createCompilerHost(options);
    const original = host.getSourceFile.bind(host);
    host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => name === fake
      ? ts.createSourceFile(fake, 'export const checkWeaveFiles = 0, operationsGraphFiles = 0, weaveFromOldForm = 0, sameEngineInput = 0;', languageVersion)
      : original(name, languageVersion, onError, shouldCreateNewSourceFile);
    const unresolved: string[] = [];
    let relativeImports = 0;
    host.resolveModuleNames = (names, containingFile) => names.map(name => {
      if (containingFile !== file || !name.startsWith('.')) return { resolvedFileName: fake, extension: ts.Extension.Ts };
      relativeImports++;
      const resolved = ts.resolveModuleName(name, containingFile, options, ts.sys).resolvedModule;
      if (!resolved) unresolved.push(name);
      return resolved ? { ...resolved, resolvedFileName: fake, extension: ts.Extension.Ts } : undefined;
    });
    const program = ts.createProgram([file], options, host);
    const source = program.getSourceFile(file);
    if (!source) return { ok: false, reason: 'operations test unreadable', diff: `expected readable source: ${file}; observed: no source file` };
    if (relativeImports !== 2 || unresolved.length) return { ok: false, reason: 'relative imports missing or unresolved', diff: `count=${relativeImports}; unresolved=${unresolved.join(', ')}` };
    const errors = program.getSemanticDiagnostics(source).filter(d => d.code === 5097);
    ctx.recorder.event('typescript-import-diagnostics', { count: errors.length });
    if (errors.length !== 0) return { ok: false, reason: 'TS5097', diff: errors.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n') };
    }
    return { ok: true };
  },
}];
