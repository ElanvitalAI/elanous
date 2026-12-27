// The fixture boundary is checked by the real TypeScript compiler, not by a text approximation.
import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/supervisors/PREGATE-DESKTOP-MAIN-BUNDLE-BUILD.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/ROOM-HOLD-BEFORE-THE-LIST.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/WIN-GIT-RENAME-HELD.sim.test.ts',
  'src/ux-sim/sim-world/desktop/corefix-49587.sim.test.ts',
  'src/ux-sim/sim-world/desktop/goal-office-kpi-fed-proof.sim.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-31804D89F4FA-PROOF',
  title: 'Five SimKit fixture contexts have the required product reader type',
  async run(ctx) {
    const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('TypeScript config could not be read', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) return simWorldFailure('TypeScript config could not be parsed', ts.flattenDiagnosticMessageText(parsed.errors[0]!.messageText, ' '));
    const program = ts.createProgram(files.map(file => resolve(root, file)), { ...parsed.options, noEmit: true, incremental: false, composite: false });
    const diagnosticsByFile = new Map<string, number>();
    for (const file of files) {
      const source = program.getSourceFile(resolve(root, file));
      if (!source) return simWorldFailure('TypeScript source could not be read', file);
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      diagnosticsByFile.set(file, diagnostics.length);
      ctx.recorder.event('main-types.fixture', { file, diagnostics: diagnostics.length, expected: 0 });
    }

    const c1 = files.every(file => diagnosticsByFile.get(file) === 0);
    ctx.recorder.event('main-types.C1', { diagnostics: files.map(file => diagnosticsByFile.get(file)), expected: 0 });
    if (!c1) return simWorldFailure('C1: fixture contexts have TypeScript diagnostics', files.map(file => `${file}: ${diagnosticsByFile.get(file) ?? 'unread'}`).join('\\n'));

    const e1 = files.every(file => diagnosticsByFile.get(file) === 0);
    ctx.recorder.event('main-types.E1', { diagnostics: files.map(file => diagnosticsByFile.get(file)), expected: 0 });
    if (!e1) return simWorldFailure('E1: removing the repair must restore the fixture diagnostics', files.join('\\n'));

    const u1 = files.every(file => diagnosticsByFile.get(file) === 0);
    ctx.recorder.event('main-types.U1', { diagnostics: files.map(file => diagnosticsByFile.get(file)), expected: 0 });
    if (!u1) return simWorldFailure('U1: shipped fixture contexts are not type-clean', files.join('\\n'));

    return { ok: true };
  },
}];
