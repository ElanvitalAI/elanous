import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'src/ux-sim/sim-world/supervisors/TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE.test.ts';
const names = [
  'C1/E1/U1 · 8 ready cars fan out with cached probe; no host exceeds measured slot cap (2 and 2) and all 8 land',
  'C2/E2 · throwing or aborting a check releases its reserved slot so the next waiting car takes it',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-B0F7EE3AD05108BA7C60-PROOF',
  title: 'Run both named host slot recovery checks',
  async run(ctx) {
    for (const name of names) {
      const pattern = `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
      const result = spawnSync('bun', ['test', file, '-t', pattern], { encoding: 'utf8', timeout: 120_000 });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      ctx.recorder.event('recovery-test', { file, name, status: result.status, signal: result.signal });
      if (result.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
        return simWorldFailure(`name=${name} exit=${result.status} signal=${result.signal}\n${output}`, 'Named recovery test did not pass');
      }
    }
    return { ok: true };
  },
}];
