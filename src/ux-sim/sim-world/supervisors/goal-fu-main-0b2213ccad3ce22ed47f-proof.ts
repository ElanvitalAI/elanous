import { spawnSync } from 'node:child_process';
import { loadShipToHqPolicy, shipLocal } from '../../../worker/capsule-ship-to-hq.js';
import { workerFleetPolicyPath } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testFile = 'src/ux-sim/sim-world/elan-organ/subagent-harvest.test.ts';
const named = 'an unreadable commit count cannot become a no-change receipt';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0B2213CCAD3CE22ED47F-PROOF',
  title: 'Unreadable commit count cannot become a no-change receipt',
  async run(ctx) {
    const test = spawnSync(process.execPath, ['test', testFile, '--test-name-pattern', named], { encoding: 'utf8', timeout: 60_000 });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    ctx.recorder.event('recovery.test', { status: test.status, output });
    if (test.error || test.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output))
      return simWorldFailure('named subagent-harvest regression did not pass', output);

    const policy = loadShipToHqPolicy(workerFleetPolicyPath());
    for (const count of ['', 'unknown', '-1']) {
      const result = shipLocal({
        id: 'synthetic',
        goalId: 'SYNTHETIC-PATCH',
        goal: 'Edit',
        baseSha: 'a'.repeat(40),
        end: { state: 'done', turns: 1, sessionId: null, reason: 'synthetic', reply: '' },
        policy,
        git: args => {
          if (args[0] === 'status') return '';
          if (args[0] === 'rev-list') return count;
          if (args[0] === 'rev-parse') return 'a'.repeat(40);
          throw Error('Unexpected write');
        },
      });
      ctx.recorder.event('recovery.check', { count, noChange: result.noChange, line: result.line });
      if (result.noChange !== undefined || !result.line.includes('ship-to-hq failed: Invalid commit count'))
        return simWorldFailure('unreadable commit count became a no-change receipt', JSON.stringify({ count, result }));
    }
    return { ok: true };
  },
}];
