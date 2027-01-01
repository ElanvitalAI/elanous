import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-998AD2BB43ED20AE8A3B-REST-REMAINING';
const file = 'src/ux-sim/sim-world/supervisors/GOAL-BROWSER-TOTP-HANDLE-PROOF.test.ts';
const name = 'fake HTTPS login via fill_otp: vault → masked field only, before SMS and mail';

export function runOtpTest(spawn: typeof spawnSync = spawnSync) {
  return spawn(process.execPath, ['test', file, '-t', name, '--timeout', '60000'], {
    cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, FORCE_COLOR: '0' },
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'OTP proof stays green and duplicate completion answers remain unmeasured',
  async run(ctx) {
    const result = runOtpTest();
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error || result.signal || result.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return { ok: false, reason: 'C1/U1: named OTP test did not pass', diff: `${result.error?.message ?? result.signal ?? ''}\n${output.slice(-5000)}` };
    }
    const goal = { contract: { core: [{ id: 'C1', claim: 'OTP test remains green' }] } } as Pick<GoalRow, 'contract'>;
    const answer = 'DONE_CONDITION C1 proven verified';
    const single = conditionRest(goal, answer);
    const duplicate = conditionRest(goal, `${answer}\n${answer}`);
    if (single !== null || duplicate !== 'REST: REMAINING — C1: OTP test remains green (not-measured: duplicate answers)') {
      return { ok: false, reason: 'E1: completion answer handling changed', diff: JSON.stringify({ single, duplicate }) };
    }
    ctx.recorder.event('otp-recovery.checked', { test: name, pass: 1, fail: 0, single: 'accepted', duplicate: 'not-measured' });
    return { ok: true };
  },
}];
