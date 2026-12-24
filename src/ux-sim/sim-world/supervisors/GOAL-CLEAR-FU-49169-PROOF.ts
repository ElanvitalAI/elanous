import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-FU-49169-PROOF',
  title: 'Codex lease review independence hand proof',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const hand = 'src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49169-PROOF.test.ts';
    const child = Bun.spawn([process.execPath, 'test', hand], { cwd: repo, env: { ...process.env, SIM_UNIVERSE_ROOT: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (exit !== 0 || !/\b1 pass\b/.test(stderr) || !/\b0 fail\b/.test(stderr)) return { ok: false, reason: 'hand test failed', diff: `${stdout}\n${stderr}` };
    ctx.recorder.event('clear-fu-49169.hand', { passed: true });
    return { ok: true };
  },
}];
