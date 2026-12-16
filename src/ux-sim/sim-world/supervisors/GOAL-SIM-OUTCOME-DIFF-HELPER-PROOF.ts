import ts from 'typescript';
import { join, resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { simWorldFailure, simWorldId, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SIM-OUTCOME-DIFF-HELPER-PROOF',
  title: 'Failure helper and world id compile; a missing diff names the helper',
  async run(ctx) {
    const api = resolve(import.meta.dir, '../types.ts');
    const fixture = join(ctx.universeRoot, 'outcome-fixture.ts');
    const check = (source: string) => {
      writeFileSync(fixture, source);
      const program = ts.createProgram([fixture], {
        noEmit: true, skipLibCheck: true, strict: true, target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
        allowImportingTsExtensions: true,
      });
      return ts.getPreEmitDiagnostics(program).filter(d => d.file?.fileName === fixture)
        .map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    };
    const prefix = `import { simWorldFailure, simWorldId, type SimWorldScenarioOutcome, type SimWorldId } from ${JSON.stringify(api)};\n`;
    const good = check(prefix + "const world: SimWorldId = simWorldId('supervisors');\nconst result: SimWorldScenarioOutcome = simWorldFailure('observed != expected');\n");
    const bad = check(prefix + "const result: SimWorldScenarioOutcome = { ok: false, reason: 'missing diff' };\nconst world: SimWorldId = 'supervisors';\n");
    const result = simWorldFailure('observed != expected', 'reason');
    if (good.length || !bad.some(d => d.includes('diff') && d.includes('SimWorldFailure')) || !bad.some(d => d.includes('SimWorldId')) || result.diff !== 'observed != expected' || result.reason !== 'reason' || simWorldId('supervisors') !== 'supervisors') {
      return simWorldFailure(JSON.stringify({ good, bad, result }), 'helper proof failed');
    }
    ctx.recorder.event('outcome-helper.typecheck', { good, bad });
    return { ok: true };
  },
}];
