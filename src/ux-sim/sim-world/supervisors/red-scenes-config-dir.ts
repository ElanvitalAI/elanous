// Exercise the real sandbox runner launch through the focused kernel contract test.
import { spawnSync } from 'node:child_process';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RED-SCENES-CONFIG-DIR',
  title: 'Sandbox runners pass config by argument',
  async run(ctx) {
    const [command, ...args] = sceneChildTestCommand(['src/ux-sim/sim-world/kernel-wall-cap.test.ts', '-t', 'sandbox runner receives config as an argument']);
    const result = spawnSync(command!, args, { cwd: process.cwd(), env: { ...sceneChildTestEnv(), NODE_ENV: process.env.NODE_ENV, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 30000 });
    if (result.status !== 0 || !result.stderr.includes('1 pass')) return simWorldFailure('sandbox runner config argument contract failed', `${result.stderr}\n${result.stdout}`);
    return { ok: true };
  },
}];
