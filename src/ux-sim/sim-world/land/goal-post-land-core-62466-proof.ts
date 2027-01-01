// The child isolates Bun's module mock: only the external cards response is altered.
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-62466-PROOF',
  title: 'Palette scene catches a misclassified HQ card',
  async run(ctx) {
    const test = resolve(import.meta.dir, '../../../../test/post-land-core-62466.test.ts');
    const child = Bun.spawn([process.execPath, 'test', '--timeout', '30000', test], {
      env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    const output = stdout + stderr;
    ctx.recorder.event('palette.real-scene-tests', { exitCode, output });
    if (exitCode !== 0 || !output.includes('3 pass') || !output.includes('0 fail')) {
      return { ok: false, reason: 'The palette real-scene controls failed', diff: output };
    }
    return { ok: true };
  },
}];
