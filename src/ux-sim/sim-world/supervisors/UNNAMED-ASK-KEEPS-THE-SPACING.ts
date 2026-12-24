import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNNAMED-ASK-KEEPS-THE-SPACING',
  title: 'An unnamed install request keeps the spacing',
  async run(ctx) {
    const file = 'src/ux-sim/sim-world/supervisors/GOAL-INSTALL-ANY-TIME-PROOF.test.ts';
    const [bun, ...args] = sceneChildTestCommand([file, '-t', 'UNNAMED-ASK-KEEPS-THE-SPACING']);
    const child = spawnSync(bun!, args, { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 180_000, env: sceneChildTestEnv() });
    const output = (child.stdout ?? '') + (child.stderr ?? '');
    const cases = ['nine minutes after the install', 'named green commit starts at once', 'unnamed after 61 minutes starts',
      'unreadable last install retains immediate behavior', 'named security change asks immediately', 'hourly landing survives an expired ask',
      'high leverage retains its earlier clock'];
    const missing = cases.filter(name => !output.includes(`(pass) UNNAMED-ASK-KEEPS-THE-SPACING · ${name}`));
    if (child.status !== 0 || missing.length) {
      const failure = output.match(/error:[\s\S]*?\(fail\)/)?.[0].replace(/\s+/g, ' ').slice(0, 600) ?? child.error?.message ?? 'no assertion detail';
      return simWorldFailure(`exit=${child.status}; missing=${missing.join(', ')}; ${failure}\n${output.slice(-6000)}`, 'All spacing scenes must pass');
    }
    ctx.recorder.event('rail.unnamed-ask-keeps-spacing', { test: file });
    return { ok: true };
  },
}];
