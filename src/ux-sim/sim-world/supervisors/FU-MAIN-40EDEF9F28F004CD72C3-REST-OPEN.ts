import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-40EDEF9F28F004CD72C3-REST-OPEN',
  title: 'Device frame scene remains green with desktop duplicate proven obsolete',
  async run(ctx) {
    const cwd = resolve(import.meta.dir, '../../../..');
    const file = 'src/ux-sim/sim-world/ops/design-device-frames-ui.test.ts';
    for (const name of [
      'ops device frames pack runs the real scene and green expectation',
      'desktop device frames pack is obsolete under single-owner pack contract',
    ]) {
      const child = Bun.spawn([process.execPath, 'test', file, '--test-name-pattern', `^${name}$`], { cwd, stdout: 'pipe', stderr: 'pipe' });
      const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      const output = stdout + stderr;
      ctx.recorder.event('device-frames-check', { name, exit, output });
      if (exit !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
        return { ok: false, reason: 'device-frames-check-failed', diff: `${name}: ${output}` };
      }
    }
    return { ok: true };
  },
}];
