// Focused compiler regression for the grid-reader test; no whole-repository typecheck.
import ts from 'typescript';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-0345E287A7C9-PROOF',
  title: 'Grid reader test parameter has a type',
  async run(ctx) {
    const file = resolve(import.meta.dir, '../../../kit/grid/ask-reader.test.ts');
    const program = ts.createProgram([file], { noEmit: true, noResolve: true, noImplicitAny: true, skipLibCheck: true, target: ts.ScriptTarget.ESNext });
    const source = program.getSourceFile(file);
    if (!source) return simWorldFailure('Could not read grid reader test', file);
    const target = source.text.indexOf('runTurn: async (opts');
    if (target < 0) return simWorldFailure('Grid reader test callback is missing', file);
    const errors = ts.getPreEmitDiagnostics(program).filter(d => d.file === source && d.code === 7006 && d.start !== undefined && d.start >= target && d.start < target + 40);
    const messages = errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '));
    ctx.recorder.event('grid-reader-type-diagnostics', { messages });
    if (messages.length !== 0) return simWorldFailure('Grid reader callback has implicit any', messages.join('\n'));
    return { ok: true };
  },
}];
