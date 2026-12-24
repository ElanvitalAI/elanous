import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAG-ASK-KEEPS-THE-SPACING',
  title: 'The lag door waits from the end of the last HQ install',
  async run(ctx) {
    const file = 'src/ux-sim/sim-world/supervisors/LAG-ASK-KEEPS-THE-SPACING.test.ts';
    const [bun, ...args] = sceneChildTestCommand([file]);
    const child = spawnSync(bun!, args, { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 180_000, env: sceneChildTestEnv() });
    const output = (child.stdout ?? '') + (child.stderr ?? '');
    const missing = ['partial', 'old', 'refused', 'failed', 'unreadable', 'damaged', 'boundary', 'crossed']
      .filter(mode => !output.includes(`(pass) lag door spacing: ${mode}`));
    if (child.status !== 0 || missing.length) return simWorldFailure(`exit=${child.status}; missing=${missing.join(', ')}\n${output.slice(-6000)}\n${child.error ?? ''}`, 'All lag door scenes must pass');
    ctx.recorder.event('rail.lag-spacing', { test: file });
    return { ok: true };
  },
}];
