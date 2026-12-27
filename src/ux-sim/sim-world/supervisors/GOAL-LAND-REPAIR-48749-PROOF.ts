import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48749-PROOF',
  title: 'HQ reads survive the merge and landing requires current green evidence',
  async run(ctx) {
    // Run the unchanged PR proof and main's gate and wrapper contracts through their real entrypoints.
    const files = [
      'src/ux-sim/sim-world/supervisors/GOAL-HAND-HQ-READ-VIA-HUB-PROOF.test.ts',
      'src/kit/hq-query-gate/hq-query-gate.test.ts',
      'src/kit/remote-hand/hq-gate-wrapper.test.ts',
    ];
    const proc = Bun.spawn(['bun', 'test', ...files], { stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    if (exit !== 0) return { ok: false, reason: 'HQ gate and wrapper contracts failed', diff: `${stdout}\n${stderr}` };
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 48749, files: ['src/kit/hq-query-gate/index.ts', 'src/kit/remote-hand/index.ts'], receiptHead: undefined });
      await world.tick();
      const missing = world.lastClass(pr.number);
      pr.receiptHead = 'a'.repeat(40);
      await world.tick();
      const stale = world.lastClass(pr.number);
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (missing !== 'no-receipt' || stale !== 'stale-head' || red !== 'baseline-failing-focused' || world.merges.size !== 0)
        return { ok: false, reason: 'Invalid evidence was not held', diff: JSON.stringify({ missing, stale, red }) };
      pr.focused = { pass: 1, fail: 0 };
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.48749', { missing, stale, red, head: pr.head, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0 ? { ok: true } : { ok: false, reason: 'Same-head green receipt did not land once', diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
