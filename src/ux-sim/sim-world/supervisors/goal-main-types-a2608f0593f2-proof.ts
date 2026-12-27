import ts from 'typescript';
import { simWorldScenarios as preview } from '../graph/play-shows-a-message-without-sending.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-A2608F0593F2-PROOF',
  title: 'Message preview refuses unapproved real starts',
  async run(ctx) {
    const file = 'src/ux-sim/sim-world/graph/play-shows-a-message-without-sending.ts';
    const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
    if (config.error) return simWorldFailure(`Cannot read TypeScript config: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`, 'config');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
    if (parsed.errors.length) return simWorldFailure(`Cannot parse TypeScript config: ${parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; ')}`, 'config');
    const program = ts.createProgram([file], { ...parsed.options, noEmit: true });
    const source = program.getSourceFile(file);
    if (!source) return simWorldFailure(`Missing source: ${file}`, 'source');
    const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
    ctx.recorder.event('preview.typecheck', { file, diagnostics: diagnostics.length });
    if (diagnostics.length !== 0) return simWorldFailure(diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; '), 'type-error');
    const scenario = preview[0];
    if (!scenario || scenario.id !== 'PLAY-SHOWS-A-MESSAGE-WITHOUT-SENDING') return simWorldFailure('Message preview scenario not found');
    const result = await scenario.run(ctx);
    if (!result.ok) return simWorldFailure(result.diff, result.reason);
    return { ok: true };
  },
}];
