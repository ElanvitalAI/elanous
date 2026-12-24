import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-19F1B91C944EB9A6E1FE-PROOF.test.ts';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-19F1B91C944EB9A6E1FE-PROOF',
  title: 'Recovery test evidence, retry pinning and open PR harvest',
  async run(ctx) {
    const result = spawnSync('bun', ['test', file], { encoding: 'utf8', timeout: 120_000 });
    ctx.recorder.event('proof-test', { file, status: result.status, signal: result.signal });
    return result.status === 0 ? { ok: true } : simWorldFailure(`exit=${result.status} signal=${result.signal}\n${result.stdout}\n${result.stderr}`, 'Recovery proof failed');
  },
}];
