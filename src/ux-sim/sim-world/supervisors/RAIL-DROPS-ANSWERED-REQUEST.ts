import { strict as assert } from 'node:assert';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-DROPS-ANSWERED-REQUEST',
  title: 'A rail request answered by an install does not install again',
  async run(ctx) {
    const proc = Bun.spawn([process.execPath, 'test', 'src/loops/rail-answered-request.test.ts'], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const output = stdout + stderr;
    assert.equal(exit, 0, output);
    assert.match(output, /\b16 pass\s+0 fail/);
    ctx.recorder.event('rail.answered.scenes', { passed: 16, failed: 0 });
    // Exercise main's cooldown and capacity admission paths alongside the answered-request change.
    const main = Bun.spawn([process.execPath, 'test', 'src/loops/rail-caller-cooldown.test.ts', 'src/kit/ops-values/capacity-admission.sim.test.ts'], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe' });
    const [mainOut, mainErr, mainExit] = await Promise.all([new Response(main.stdout).text(), new Response(main.stderr).text(), main.exited]);
    assert.equal(mainExit, 0, mainOut + mainErr);
    assert.match(mainOut + mainErr, /\b0 fail/);
    ctx.recorder.event('rail.main.compatibility', { ok: true });
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-64659-PROOF',
  title: 'Answered rail requests stay safe',
  async run(ctx) {
    return simWorldScenarios[0]!.run(ctx);
  },
}];
