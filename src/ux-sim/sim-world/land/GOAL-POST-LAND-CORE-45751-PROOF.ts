import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45751-PROOF',
  title: 'Stable gate slot recovers from pruned mirror objects',
  async run(ctx) {
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    const result = spawnSync(process.execPath, ['test', 'src/self-implement/gate-remote-slot-dangling.sim.test.ts'], {
      cwd: root, encoding: 'utf8', timeout: 90000,
    });
    if (result.status !== 0) throw new Error(`remote slot recovery test failed: ${result.stderr || result.error?.message || result.stdout}`);
    ctx.recorder.event('land.gate.slot-pruned-recovery', { status: result.status });
    return { ok: true };
  },
}];
