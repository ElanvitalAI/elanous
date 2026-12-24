import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';

const file = 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-9B9362AF7B899CC60850-PROOF.test.ts';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-9B9362AF7B899CC60850-PROOF',
  title: 'Recovery evidence, pinned retry and hypothetical open PR harvest',
  async run(ctx) {
    const [command, ...args] = sceneChildTestCommand([file]);
    const result = spawnSync(command!, args, { encoding: 'utf8', env: sceneChildTestEnv(), timeout: 120_000 });
    ctx.recorder.event('proof-test', { file, status: result.status, signal: result.signal, ...(result.status === 0 ? {} : { stdout: result.stdout, stderr: result.stderr }) });
    return result.status === 0 ? { ok: true } : simWorldFailure(`exit=${result.status} signal=${result.signal}\n${result.stdout}\n${result.stderr}`, 'Recovery proof failed');
  },
}];
