// MAIN-TYPES-6FE139ED5274-REST-REMAINING-REST-REMAINING — the reported restart branch stays typed,
// a failed source read stays visible, and the already delivered scene file stays as it is.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as previous } from './main-types-6fe139ed5274-rest-remaining.js';
import { wakeRestartTypeDiagnostics } from './wake-restart-typecheck.js';

const deliveredScene = 'src/ux-sim/sim-world/supervisors/main-types-6fe139ed5274-rest-remaining.ts';
const restartSource = 'src/ux-sim/sim-world/supervisors/WAKE-RESTART-FROM-THE-REAL-START.ts';
const fixedBranch = `    if (core.status === 'rejected') {
      const detail = String(core.reason).split('\\n')[0];
      failures.push(\`C1 expected one restored wake turn through the shipped TUI; observed \${detail}\`);
      failures.push(\`U1 expected the test-universe shipped TUI to restore and fire once; observed \${detail}\`);
    } else if (!core.value.ok) {
      const detail = core.value.diff.split('\\n')[0];`;
const brokenBranch = `    if (core.status === 'rejected' || !core.value.ok) {
      const detail = core.status === 'rejected' ? String(core.reason).split('\\n')[0] : core.value.diff.split('\\n')[0];`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-6FE139ED5274-REST-REMAINING-REST-REMAINING',
  title: 'Restart branch stays typed and the delivered scene stays in place',
  async run(ctx) {
    try {
      const root = resolve(import.meta.dir, '../../../..');
      const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
      const diagnostics = wakeRestartTypeDiagnostics(read);
      if (diagnostics.length !== 0) {
        return simWorldFailure(`C1 expected no restart type diagnostics; observed ${diagnostics.join('; ')}`, 'restart-diagnostics');
      }
      const delivered = read(deliveredScene);
      if (!delivered.includes("id: 'MAIN-TYPES-6FE139ED5274-REST-REMAINING'") || !delivered.includes('wakeRestartTypeDiagnostics')) {
        return simWorldFailure('E1 expected the delivered restart scene to stay in place', 'delivered-scene-moved');
      }
      const source = read(restartSource);
      if (!source.includes(fixedBranch)) {
        return simWorldFailure('U1 expected the fixed restart branch at the real supervisor entry', 'fixed-branch-missing');
      }
      const regression = wakeRestartTypeDiagnostics(path => path === restartSource ? source.replace(fixedBranch, brokenBranch) : read(path));
      if (!regression.some(diagnostic => diagnostic.startsWith('TS2339:'))) {
        return simWorldFailure(`U1 expected TS2339 for the original broken branch; observed ${regression.join('; ') || 'none'}`, 'regression-hidden');
      }
      let readError = '';
      try {
        wakeRestartTypeDiagnostics(() => { throw new Error('synthetic source read failed'); });
      } catch (error) {
        readError = error instanceof Error ? error.message : String(error);
      }
      if (readError !== 'synthetic source read failed') {
        return simWorldFailure(`U1 expected source read failure to remain visible; observed ${readError || 'none'}`, 'read-hidden');
      }
      const preserved = await previous[0]!.run(ctx);
      if (!preserved.ok) return simWorldFailure(`E1 expected previous scene to pass; observed ${preserved.diff}`);
      ctx.recorder.event('remaining-restart-type-proof', {
        diagnostics: 0,
        deliveredScene: 'unchanged-check',
        regression: 'TS2339',
        readError,
        previousScene: 'passed',
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`C1 expected the local proof to complete; observed ${String(error)}`);
    }
  },
}];
