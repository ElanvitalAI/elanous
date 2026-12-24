import { spawnSync } from 'node:child_process';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52614-PROOF',
  title: 'Spot Node proof stays isolated and the repaired head needs its own green receipt',
  async run(ctx) {
    // Run the real spot proof in a worker whose host policy overrides cannot be read.
    const worker = spawnSync(process.execPath, ['-e', `import { spotNodeProof } from ${JSON.stringify(new URL('./GOAL-SPOT-IMAGE-NO-NODE-PROOF.ts', import.meta.url).href)}; console.log(JSON.stringify(spotNodeProof(process.argv[1])));`, ctx.universeRoot], {
      encoding: 'utf8',
      env: { ...process.env, ELANOUS_HOST_READINESS_POLICY: '/nonexistent/spot-node-policy.yaml', ELANOUS_RESOURCE_READINESS_POLICY: '/nonexistent/spot-node-contract.yaml' },
    });
    if (worker.status !== 0) return { ok: false, diff: `spot proof worker failed: ${worker.stderr}` };
    let spot: unknown;
    try { spot = JSON.parse(worker.stdout); } catch { return { ok: false, diff: 'spot proof worker returned invalid JSON' }; }
    const expected = { rejected: true, missing: false, installed: true, existingRejected: true, extractedRejected: true };
    if (JSON.stringify(spot) !== JSON.stringify(expected)) return { ok: false, diff: `spot proof: ${JSON.stringify(spot)}` };

    const outcomes: Record<string, string | number | undefined> = {};
    for (const kind of ['missing', 'stale', 'red', 'conflict', 'green'] as const) {
      const world = new LandWorld(ctx.seed, kind === 'conflict' ? { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) } : {});
      try {
        const pr = world.add({ number: 52614, head: 'b'.repeat(40), files: ['src/kit/gate-desk/spot-image-no-node.test.ts'],
          ...(kind === 'missing' ? { receiptHead: undefined } : {}),
          ...(kind === 'stale' ? { receiptHead: 'e0de05144223d95ffde09e84797910baaf3bbb92' } : {}),
          ...(kind === 'red' ? { focused: { pass: 0, fail: 1 } } : {}),
        });
        await world.tick();
        await world.tick();
        outcomes[kind] = world.merges.get(pr.number) ?? world.lastClass(pr.number);
        if (world.violations.length) return { ok: false, diff: world.violations.join('; ') };
      } finally { world.dispose(); }
    }
    ctx.recorder.event('land.repair.52614', { spot, outcomes });
    return outcomes.missing === 'no-receipt' && outcomes.stale === 'stale-head'
      && outcomes.red === 'baseline-failing-focused' && outcomes.conflict === 'merge-conflict' && outcomes.green === 1
      ? { ok: true } : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
