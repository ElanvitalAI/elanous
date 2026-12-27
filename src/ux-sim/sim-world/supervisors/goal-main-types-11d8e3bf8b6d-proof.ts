import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as liaison } from './core-findings-other-5-rest-u1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const targets = [
  'src/ux-sim/sim-world/supervisors/core-findings-other-5-rest-u1.ts',
  'src/ux-sim/sim-world/supervisors/core-findings-other-5-rest-u1.sim.test.ts',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-11D8E3BF8B6D-PROOF',
  title: 'Readonly liaison labels compile and the real loader preserves policy',
  async run(ctx) {
    const config = ts.readConfigFile(resolve(repo, 'tsconfig.gate.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure(ts.flattenDiagnosticMessageText(config.error.messageText, ' '), 'config unreadable');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
    if (parsed.errors.length) return simWorldFailure(parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; '), 'invalid config');
    const files = targets.map(file => resolve(repo, file));
    const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
    for (const [index, file] of files.entries()) {
      const source = program.getSourceFile(file);
      if (!source) return simWorldFailure(`Missing source: ${targets[index]}`, 'source unreadable');
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      if (diagnostics.length !== 0) {
        const detail = diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ');
        return simWorldFailure(`${targets[index]}: ${detail}`, 'type-error');
      }
      ctx.recorder.event('liaison.typecheck', { file: targets[index], diagnostics: 0 });
    }
    const scene = liaison[0];
    if (!scene) return simWorldFailure('Liaison scenario missing', 'scene missing');
    const result = await scene.run(ctx);
    if (result.ok !== true) return simWorldFailure(JSON.stringify(result), 'liaison behavior regressed');
    return { ok: true };
  },
}];
