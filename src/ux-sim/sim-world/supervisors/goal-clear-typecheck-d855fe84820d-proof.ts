import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Check the affected files with the repository's actual compiler options, not a looser fixture config.
const files = [
  'apps/desktop/src/atelier-storyboard/episode-ledger.ts',
  'apps/desktop/src/supervised-hand.ts',
  'scripts/release-loop/release-showcase.ts',
  'src/loops/scheduled-product-limit.ts',
  'src/loops/scheduled-product-storyboard.test.ts',
  'src/loops/scheduled-product-storyboard.ts',
  'src/ux-sim/sim-world/desktop/ATELIER-EDGES-DIST-GRANT-PSD.ts',
  'src/ux-sim/sim-world/desktop/SKYDIVE-APP-PROVES-ITS-NEXUS.ts',
  'src/ux-sim/sim-world/fleet/motion-runs-by-schedule.ts',
  'src/ux-sim/sim-world/fleet/unnamed-cause-needs-no-answer.ts',
  'src/ux-sim/sim-world/guardian/lane-host-share-row-checks.ts',
  'src/ux-sim/sim-world/judge/judge-collect-real-files.ts',
  'src/ux-sim/sim-world/ops/spot-different-still-works.ts',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-TYPECHECK-D855FE84820D-PROOF',
  title: 'Recorded typecheck diagnostics remain repaired',
  async run(ctx) {
    const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
    if (config.error) return simWorldFailure('Cannot read TypeScript config', 'config');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
    if (parsed.errors.length) return simWorldFailure('Cannot parse TypeScript config', 'config');
    const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
    for (const file of files) {
      const source = program.getSourceFile(file);
      if (!source) return simWorldFailure(`Missing source: ${file}`, 'source');
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      ctx.recorder.event('typecheck', { file, diagnostics: diagnostics.length, expected: 0 });
      if (diagnostics.length) return simWorldFailure(`${file}: ${diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')}`, 'type-error');
    }
    return { ok: true };
  },
}];
