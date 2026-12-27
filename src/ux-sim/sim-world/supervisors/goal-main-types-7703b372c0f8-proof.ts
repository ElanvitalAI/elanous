import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { buildWorkTogetherChildTools } from '../../../skills/tools/work-together.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-7703B372C0F8-PROOF',
  title: 'Work together result keeps its typed success flag',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const file = join(repo, 'src/kit/union-spec/document.test.ts');
    const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
    assert.equal(config.error, undefined, 'TypeScript configuration must be readable');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
    assert.deepEqual(parsed.errors, [], 'TypeScript configuration must be valid');
    const program = ts.createProgram([file], { ...parsed.options, noEmit: true });
    const source = program.getSourceFile(file);
    assert.ok(source, 'document.test.ts must be present in the program');
    const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
    assert.deepEqual(diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`), [], 'document.test.ts must have no TypeScript errors');

    // A separate negative control removes only the repair in the compiler's view.
    const productFile = join(repo, 'src/skills/tools/work-together.ts');
    const product = ts.sys.readFile(productFile);
    assert.ok(product, 'work-together.ts must be readable');
    const repaired = 'export async function dispatchWorkTogether(args: Record<string, unknown>, context: ToolRuntimeContext) {';
    const removed = "export async function dispatchWorkTogether(args: Record<string, unknown>, context: ToolRuntimeContext): Promise<import('../../tool-runtime/types.js').ToolRunResult> {";
    assert.equal(product.split(repaired).length, 2, 'repair must occur exactly once');
    const host = ts.createCompilerHost({ ...parsed.options, noEmit: true });
    const readFile = host.readFile.bind(host);
    host.readFile = (path) => resolve(path) === productFile ? product.replace(repaired, removed) : readFile(path);
    const cutProgram = ts.createProgram([file], { ...parsed.options, noEmit: true }, host);
    const cutSource = cutProgram.getSourceFile(file);
    assert.ok(cutSource, 'document.test.ts must be present in the negative control');
    const cutDiagnostics = cutProgram.getSemanticDiagnostics(cutSource);
    const missingOkLines = cutDiagnostics.filter(d => d.code === 2339 && ts.flattenDiagnosticMessageText(d.messageText, ' ').includes("Property 'ok' does not exist on type 'ToolRunResult'"))
      .map(d => cutSource.getLineAndCharacterOfPosition(d.start ?? 0).line + 1);
    assert.deepEqual(missingOkLines, [30, 51, 57, 66, 71, 80, 85, 89], 'removing the repair must restore the eight TS2339 errors');
    const forwarded: string[] = [];
    const child = buildWorkTogetherChildTools({
      surface: 'chat',
      agentDispatchTool: async (name) => {
        forwarded.push(name);
        return { output: 'fake read result' };
      },
    }, 0);
    assert.ok(child.dispatchTool, 'child dispatch must exist');
    const result = await child.dispatchTool('work_together', { document: 'not launched' });
    assert.deepEqual(result, { ok: false, error: 'work_together refused before launch: depth 1 reaches nesting.max_depth 1' });
    assert.deepEqual(forwarded, []);
    assert.deepEqual(await child.dispatchTool('Read', { path: 'example.txt' }), { output: 'fake read result' });
    assert.deepEqual(forwarded, ['Read']);
    ctx.recorder.event('work-together.typecheck', { diagnostics: diagnostics.length, refused: true, forwarded });
    return { ok: true };
  },
}];
