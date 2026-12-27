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
  id: 'GOAL-MAIN-TYPES-0D536B08C2AC-PROOF',
  title: 'Five scenario fixtures meet the product reader contract',
  async run(ctx) {
    const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('TypeScript config could not be read', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) return simWorldFailure('TypeScript config could not be parsed', ts.flattenDiagnosticMessageText(parsed.errors[0]!.messageText, ' '));
    const program = ts.createProgram(files.map(file => resolve(root, file)), { ...parsed.options, noEmit: true, incremental: false, composite: false });
    for (const file of files) {
      const source = program.getSourceFile(resolve(root, file));
      if (!source) return simWorldFailure('TypeScript source could not be read', file);
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      ctx.recorder.event('main-types.fixture', { file, diagnostics: diagnostics.length, expected: 0 });
      if (diagnostics.length !== 0) return simWorldFailure(`${file}: expected 0 diagnostics, observed ${diagnostics.length}`, diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n'));
    }
    return { ok: true };
  },
}];
