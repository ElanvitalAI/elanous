// GOAL-MAIN-TYPES-C71418BABE9D-PROOF — focused regression guard for the RECOVERY inbox.
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const checkedFiles = [
  'src/ux-sim/mock-seat-pty-frame.ts',
  'src/ux-sim/mock-seat-pty-sequence.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-CARD-PROCESS-REPLAY-VIEW-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-NEEDS-HUMAN-ONE-THING-CARD-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/rtcu-chat-voice-screen-next.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/rtcu-layer-badge-on-card.sim.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-C71418BABE9D-PROOF',
  title: 'Reported main type errors stay clear',
  async run(ctx) {
    const projectRoot = resolve(import.meta.dir, '../../../..');
    const config = ts.readConfigFile(join(projectRoot, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) {
      const detail = ts.flattenDiagnosticMessageText(config.error.messageText, ' ');
      return simWorldFailure('Cannot read repository TypeScript config', detail);
    }
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, projectRoot);
    if (parsed.errors.length !== 0) {
      const detail = parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; ');
      return simWorldFailure('Cannot parse repository TypeScript config', detail);
    }
    const program = ts.createProgram(checkedFiles.map(file => join(projectRoot, file)), parsed.options);
    const failures: string[] = [];
    for (const file of checkedFiles) {
      const source = program.getSourceFile(join(projectRoot, file));
      if (!source) {
        failures.push(`${file}: compiler could not read source`);
        continue;
      }
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      ctx.recorder.event('main-types.file-check', { file, diagnostics: diagnostics.length, expected: 0 });
      for (const diagnostic of diagnostics) {
        failures.push(`${file}: TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
      }
    }
    if (failures.length !== 0) {
      const details = failures.join('\n');
      return simWorldFailure(details, details);
    }
    ctx.recorder.event('main-types.recovery-inbox-clear', { files: checkedFiles.length, diagnostics: 0 });
    return { ok: true };
  },
}];
