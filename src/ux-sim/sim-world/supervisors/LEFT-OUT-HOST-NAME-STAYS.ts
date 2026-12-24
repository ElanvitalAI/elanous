import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEFT-OUT-HOST-NAME-STAYS',
  title: 'Repeated answers retain the left-out spot until it catches up',
  async run(ctx) {
    const file = 'src/ux-sim/sim-world/supervisors/GOAL-INSTALL-ANY-TIME-PROOF.test.ts';
    const [bun, ...args] = sceneChildTestCommand([file, '-t', 'two asks remember the left-out spot']);
    const child = spawnSync(bun!, args, { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 180_000, env: sceneChildTestEnv() });
    const output = (child.stdout ?? '') + (child.stderr ?? '');
    const missing = ['false', 'true'].filter(value => !output.includes(`(pass) two asks remember the left-out spot; caught up between asks: ${value}`));
    if (child.status !== 0 || missing.length) return simWorldFailure(`exit=${child.status}; missing=${missing.join(', ')}\n${output.slice(-6000)}\n${child.error ?? ''}`, 'Both rail scenes must pass');
    ctx.recorder.event('rail.left-out-host-name-stays', { test: file });
    return { ok: true };
  },
}];
