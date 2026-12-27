import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { withoutFinalSupplement } from '../../../core-turn/final-supplement.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-BEF19D9902D2-PROOF',
  title: 'Main type errors remain repaired',
  async run(ctx) {
    const multiBlockResult = withoutFinalSupplement([{ role: 'assistant', content: [{ type: 'text', text: 'before' }, { type: 'text', text: 'answer notes' }] }], { answer: 'answer', supplement: ' notes', finalText: 'answer notes' });
    if (JSON.stringify(multiBlockResult) !== JSON.stringify([{ role: 'assistant', content: [{ type: 'text', text: 'before' }, { type: 'text', text: 'answer' }] }])) return simWorldFailure('last text block was not cleaned', JSON.stringify(multiBlockResult));
    const repo = resolve(import.meta.dir, '../../../..');
    const proofRoot = join(ctx.universeRoot, 'type-proof');
    const sources = ['src/core-turn/final-supplement.ts', 'src/graph-v2/same-engine-input.operations.test.ts'];
    for (const file of sources) {
      const destination = join(proofRoot, file);
      mkdirSync(resolve(destination, '..'), { recursive: true });
      writeFileSync(destination, readFileSync(join(repo, file)));
    }
    writeFileSync(join(proofRoot, 'src/llm.ts'), "export type LLMMessage = { role: string; content: string | ({ type: 'text'; text: string } | { type: 'tool_use'; id: string })[] };\n");
    writeFileSync(join(proofRoot, 'src/graph-v2/from-old-form.ts'), "export declare function operationsGraphFiles(paths: string[]): string[]; export declare function checkWeaveFiles(files: string[], options: object): { status: string }[]; export declare function weaveFromOldForm(text: string): { text: string };\n");
    writeFileSync(join(proofRoot, 'src/graph-v2/same-engine-input.ts'), "export declare function sameEngineInput(a: string, b: string, options: object): string[];\n");
    const proofOptions: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, skipLibCheck: true, noEmit: true, types: [] };
    const proofProgram = ts.createProgram(sources.map(file => join(proofRoot, file)), proofOptions);
    const diagnostics = ts.getPreEmitDiagnostics(proofProgram).filter(d => d.file && sources.some(file => d.file?.fileName === join(proofRoot, file)) && [2550, 7006, 5097].includes(d.code));
    const lines = diagnostics.map(d => `${d.file?.fileName.slice(proofRoot.length + 1)} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    ctx.recorder.event('type-diagnostics', { lines });
    if (lines.length !== 0) return simWorldFailure(`expected zero reported type errors: ${lines.join('; ')}`, lines.join('\n'));
    const root = resolve(import.meta.dir, '../../../..');
    const files = ['src/core-turn/final-supplement.ts', 'src/graph-v2/same-engine-input.operations.test.ts'].map(f => resolve(root, f));
    const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('cannot read tsconfig', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) return simWorldFailure('invalid tsconfig', parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('\n'));
    const options = { ...parsed.options, noEmit: true };
    const host = ts.createCompilerHost(options);
    const readFile = host.readFile.bind(host);
    const llm = resolve(root, 'src/llm.ts');
    const barrel = readFile(llm);
    if (barrel === undefined) return simWorldFailure('missing LLM barrel', llm);
    const barrelAst = ts.createSourceFile(llm, barrel, ts.ScriptTarget.Latest, true);
    const exports = barrelAst.statements.filter((node): node is ts.ExportDeclaration =>
      ts.isExportDeclaration(node) && !!node.exportClause && ts.isNamedExports(node.exportClause)
      && node.exportClause.elements.some(element => element.name.text === 'LLMMessage'));
    if (exports.length !== 1 || !exports[0].moduleSpecifier) return simWorldFailure('LLMMessage barrel export changed');
    // Keep the actual type re-export and its real dependency tree, not the barrel's unrelated runtime imports.
    const typeBarrel = exports[0].getText(barrelAst);
    const graphDependencies = new Set(['src/graph-v2/from-old-form.ts', 'src/graph-v2/same-engine-input.ts'].map(f => resolve(root, f)));
    host.readFile = file => {
      const path = resolve(file);
      if (path === llm) return typeBarrel;
      // TS5097 depends on resolving the import path, not the imported implementation.
      if (graphDependencies.has(path)) return 'export {};';
      return readFile(file);
    };
    const program = ts.createProgram(files, options, host);
    for (const [index, file] of files.entries()) {
      const source = program.getSourceFile(file);
      if (!source) return simWorldFailure('missing typecheck input', file);
      const errors = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]
        .filter(d => index === 0 || d.code === 5097);
      if (errors.length) {
        const detail = errors.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n');
        return simWorldFailure(`reported type errors remain: ${detail}`, detail);
      }
    }
    const typeSource = program.getSourceFile(llm);
    if (!typeSource || !program.getSourceFile(resolve(root, 'src/llm/types.ts'))) return simWorldFailure('real LLM message type unavailable');
    const input = [{ role: 'assistant' as const, content: [{ type: 'text' as const, text: 'answer\nchecks' }] }];
    const result = withoutFinalSupplement(input, { answer: 'answer', supplement: '\nchecks', finalText: 'answer\nchecks' });
    if (JSON.stringify(result) !== '[{"role":"assistant","content":[{"type":"text","text":"answer"}]}]') return simWorldFailure('final supplement behavior changed', JSON.stringify(result));
    ctx.recorder.event('main-types-proof', { diagnostics: 0, answer: 'answer' });
    return { ok: true };
  },
}];
