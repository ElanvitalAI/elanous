import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'INSTALLED-ASK-ENDS-WITHOUT-A-GONE-SPOT';
const file = 'src/ux-sim/sim-world/supervisors/GOAL-INSTALL-ANY-TIME-PROOF.test.ts';
const cases = ['disposable', 'non-disposable', 'mixed'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A lost disposable spot does not repeat a fleet install',
  async run(ctx) {
    // Run the existing real rail entry-point scenes and require every case to be measured.
    const [bun, ...args] = sceneChildTestCommand([file, '-t', 'a waiting ask after a']);
    const child = spawnSync(bun!, args, {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 180_000, env: sceneChildTestEnv(),
    });
    const output = (child.stdout ?? '') + (child.stderr ?? '');
    const missing = cases.filter(name => !output.includes(`(pass) a waiting ask after a ${name} host failure`));
    if (child.status !== 0 || missing.length) return simWorldFailure(`exit=${child.status}; missing=${missing.join(', ')}\n${output.slice(-6000)}\n${child.error ?? ''}`, 'Rail retry scenes did not all pass');
    ctx.recorder.event('rail.ask-after-host-failure', { cases, test: file });
    return { ok: true };
  },
}];
