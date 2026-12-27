// Simulated landing receipts do not establish a live pregate result.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57216-PROOF',
  title: 'State provenance ratchet and same-head landing admission for PR 57216',
  async run(ctx) {
    const scene = readFileSync(resolve(import.meta.dir, '../nexus/nexus-stall-names-its-job.ts'), 'utf8');
    if (!/ELANOUS_STATE_DIR:\s*stateDir,\s*ELANOUS_STATE_DIR_SOURCE:\s*'explicit'/.test(scene)) {
      return { ok: false, diff: 'The isolated Nexus child must pair its state root with explicit provenance' };
    }
    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 57216, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40),
        files: ['src/ux-sim/sim-world/nexus/nexus-stall-names-its-job.ts'] });
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0)
        return { ok: false, diff: 'Stale receipt did not pin the PR' };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(pr.number) !== 'baseline-failing-focused' || world.merges.size !== 0)
        return { ok: false, diff: 'Red check did not pin the PR' };
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(pr.number) !== 'merge-conflict' || world.merges.size !== 0)
        return { ok: false, diff: 'Conflict did not pin the PR' };
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0)
        return { ok: false, diff: 'Old receipt was accepted for the new head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.57216', { merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0
        ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally { world.dispose(); }
  },
}];
