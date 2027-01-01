import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/browser/BROWSER-ORIGIN-REBIND-BEFORE-FILL.sim.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-571BC5F1A8A5CDA81BC1-REST-REMAINING',
  title: 'Protected browser login regression and duplicate condition answers',
  async run(ctx) {
    const goal = { contract: { core: [{ id: 'C1', claim: 'protected desktop login across navigation and account changes' }] } } as Pick<GoalRow, 'contract'>;
    const answer = 'DONE_CONDITION C1 proven verified';
    const single = conditionRest(goal, answer);
    const duplicate = conditionRest(goal, `${answer}\n${answer}`);
    const missing = conditionRest(goal, 'DONE_CONDITION C2 proven verified');
    if (single !== null || duplicate !== 'REST: REMAINING — C1: protected desktop login across navigation and account changes (not-measured: duplicate answers)' || missing !== 'REST: REMAINING — C1: protected desktop login across navigation and account changes (not-measured: no valid answer)') {
      return simWorldFailure('Condition receipt handling changed', JSON.stringify({ single, duplicate, missing }));
    }
    // This is the previously delivered real browser regression, including its vault reads.
    const result = spawnSync(process.execPath, ['test', file], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('browser-origin-rebind-regression', { status: result.status, signal: result.signal, output });
    if (result.error || result.signal || result.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output) || /^\s*[1-9]\d* skip\b/m.test(output)) {
      return simWorldFailure('Browser regression did not complete with one pass and zero failures', result.error?.message ?? output.slice(-2000));
    }
    return { ok: true };
  },
}];
