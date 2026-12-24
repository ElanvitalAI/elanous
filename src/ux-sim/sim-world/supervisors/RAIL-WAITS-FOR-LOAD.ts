import { strict as assert } from 'node:assert';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-WAITS-FOR-LOAD',
  title: 'Rail waits for headquarters load without losing the request',
  async run(ctx) {
    const proc = Bun.spawn([process.execPath, 'test', 'src/loops/rail-waits-for-load.test.ts'], {
      cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
    ]);
    const output = stdout + stderr;
    assert.equal(exit, 0, output);
    assert.match(output, /\b16 pass\s+0 fail/);
    ctx.recorder.event('rail.load.scenes', { passed: 16, failed: 0 });
    return { ok: true };
  },
}];
