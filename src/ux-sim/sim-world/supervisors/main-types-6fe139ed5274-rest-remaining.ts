// MAIN-TYPES-6FE139ED5274-REST-REMAINING — prove the shipped supervisor stays typed and runnable.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as restart } from './WAKE-RESTART-FROM-THE-REAL-START.js';
import { wakeRestartTypeDiagnostics } from './wake-restart-typecheck.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-6FE139ED5274-REST-REMAINING',
  title: 'Main type errors stay absent while restart behavior remains green',
  async run(ctx) {
    try {
      const root = resolve(import.meta.dir, '../../../..');
      const diagnostics = wakeRestartTypeDiagnostics(path => readFileSync(resolve(root, path), 'utf8'));
      if (diagnostics.length !== 0) return simWorldFailure(`C1 expected no restart type diagnostics; observed ${diagnostics.join('; ')}`);

      const sourcePath = 'src/ux-sim/sim-world/supervisors/WAKE-RESTART-FROM-THE-REAL-START.ts';
      const fixed = `if (core.status === 'rejected') {\n      const detail = String(core.reason).split('\\n')[0];\n      failures.push(\`C1 expected one restored wake turn through the shipped TUI; observed \${detail}\`);\n      failures.push(\`U1 expected the test-universe shipped TUI to restore and fire once; observed \${detail}\`);\n    } else if (!core.value.ok) {\n      const detail = core.value.diff.split('\\n')[0];`;
      const broken = `if (core.status === 'rejected' || !core.value.ok) {\n      const detail = core.status === 'rejected' ? String(core.reason).split('\\n')[0] : core.value.diff.split('\\n')[0];`;
      const original = readFileSync(resolve(root, sourcePath), 'utf8');
      if (!original.includes(fixed)) return simWorldFailure('U1 expected the fixed restart branch to exist exactly');
      const regression = wakeRestartTypeDiagnostics(path => path === sourcePath ? original.replace(fixed, broken) : readFileSync(resolve(root, path), 'utf8'));
      if (!regression.some(diagnostic => diagnostic.startsWith('TS2339:'))) return simWorldFailure(`U1 expected TS2339 for the original broken branch; observed ${regression.join('; ')}`);

      let readError = '';
      try {
        wakeRestartTypeDiagnostics(() => { throw new Error('synthetic source read failed'); });
      } catch (error) {
        readError = error instanceof Error ? error.message : String(error);
      }
      if (readError !== 'synthetic source read failed') return simWorldFailure(`U1 expected source read failure to remain visible; observed ${readError}`);

      const result = await restart[0]!.run(ctx);
      if (!result.ok) return simWorldFailure(`E1 expected the existing restart behavior to remain green; observed ${result.diff}`);
      ctx.recorder.event('main-types-rest-remaining', {
        diagnostics: 0,
        readError,
        preservedRestartBehavior: 'passed',
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`C1 expected the real supervisor proof to complete; observed ${String(error)}`);
    }
  },
}];
