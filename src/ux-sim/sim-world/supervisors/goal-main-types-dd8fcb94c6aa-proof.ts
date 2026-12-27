import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-DD8FCB94C6AA-PROOF',
  title: 'src/harness/harness-cli-command.ts passes TypeScript check with zero TS2559 or other errors',
  async run(ctx) {
    const target = 'src/harness/harness-cli-command.ts';
    const configPath = resolve(REPO, 'tsconfig.gate.json');
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    if (config.error) {
      return simWorldFailure(ts.flattenDiagnosticMessageText(config.error.messageText, ' '), 'config');
    }
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO);
    if (parsed.errors.length > 0) {
      return simWorldFailure(
        parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '),
        'config',
      );
    }
    const filePath = resolve(REPO, target);
    const program = ts.createProgram([filePath], { ...parsed.options, noEmit: true });
    const source = program.getSourceFile(filePath);
    if (!source) {
      return simWorldFailure(`Missing source: ${target}`, 'source');
    }
    const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
    ctx.recorder.event('main-types.typecheck', {
      file: target,
      diagnostics: diagnostics.length,
      expected: 0,
      universeRoot: ctx.universeRoot,
    });
    if (diagnostics.length !== 0) {
      const summary = diagnostics
        .map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`)
        .join('; ');
      return simWorldFailure(`${target}: ${summary}`, 'type-error');
    }
    return { ok: true };
  },
}];
