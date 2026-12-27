// Exercise the existing end-to-end pull-queue test, which uses the real worker and a fake relay.
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-OUTBOUND-ONLY-WORKER',
  title: 'Spot phase 2 outbound-only worker without tailnet',
  async run(ctx) {
    const testFile = join(import.meta.dir, '../supervisors/GOAL-SPOT-PULL-QUEUE-ALL-WORK-PROOF.test.ts');
    const child = Bun.spawn([process.execPath, 'test', testFile], {
      stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(60_000),
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    const output = stdout + '\n' + stderr;
    const ok = exit === 0 && /\b1 pass\b/.test(output) && /\b0 fail\b/.test(output);
    ctx.recorder.event('spot.outbound.pull-queue', { exit, ok });
    return ok ? { ok: true } : { ok: false, diff: `pull-queue test failed (exit ${exit}): ${output.slice(-4000)}` };
  },
}];
