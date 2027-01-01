// The receipt and merge below are simulated; they do not establish a live pregate or landing.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';
import { simWorldScenarios as repairScenes } from './GOAL-FU-RECOVERY-3913DD44C7FE17721FFC-2248-PROOF.js';

export async function exerciseLanding(seed: number): Promise<SimWorldScenarioOutcome> {
  const world = new LandWorld(seed);
  try {
    const pr = world.add({ number: 52292, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40), files: ['src/worker/pre-push-hook.ts'] });
    await world.tick();
    if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0)
      return { ok: false, diff: 'Stale receipt was not held' };
    pr.receiptHead = pr.head;
    pr.focused = { pass: 0, fail: 1 };
    await world.tick();
    if (world.lastClass(pr.number) !== 'baseline-failing-focused' || world.merges.size !== 0)
      return { ok: false, diff: 'Red focused receipt was not held' };
    pr.focused = { pass: 1, fail: 0 };
    world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
    await world.tick();
    if (world.lastClass(pr.number) !== 'merge-conflict' || world.merges.size !== 0)
      return { ok: false, diff: 'Merge conflict was not held' };
    delete world.hooks.landResult;
    pr.head = 'c'.repeat(40);
    await world.tick();
    if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0)
      return { ok: false, diff: 'Old receipt accepted for repaired head' };
    pr.receiptHead = pr.head;
    await world.tick();
    await world.tick();
    if (world.merges.get(pr.number) !== 1 || world.violations.length !== 0)
      return { ok: false, diff: JSON.stringify({ ledger: world.ledger(), violations: world.violations }) };
    return { ok: true };
  } finally { world.dispose(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52292-PROOF',
  title: 'PR 52292 repair behavior and same-head landing admission',
  async run(ctx) {
    const landing = await exerciseLanding(ctx.seed);
    if (!landing.ok) return landing;
    const repair = repairScenes.find(scene => scene.id === 'GOAL-FU-RECOVERY-3913DD44C7FE17721FFC-2248-PROOF');
    if (!repair) return { ok: false, diff: 'Original repair proof is missing' };
    const universeRoot = join(ctx.universeRoot, 'repair');
    mkdirSync(universeRoot, { recursive: true });
    const result = await repair.run({ ...ctx, universeRoot });
    if (!result.ok) return result;
    ctx.recorder.event('land.repair.52292', { simulatedSameHeadLanding: true, repairScene: true });
    return { ok: true };
  },
}];
