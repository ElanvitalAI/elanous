// GOAL-LAND-REPAIR-59615-PROOF — PR #59615 changed-tsc repair and same-head landing admission proof.
// Simulated receipts test landing decisions; they do not establish a live pregate result.
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as closeWaitScenarios } from './failure-close-waits-for-conductor.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59615-PROOF',
  title: 'PR #59615 conductor close scene passes and landing requires a same-head green receipt',
  async run(ctx) {
    const closeScene = closeWaitScenarios[0];
    if (!closeScene) return { ok: false, reason: 'Conductor close scene missing', diff: '' };
    const closeResult = await closeScene.run(ctx);
    if (!closeResult.ok) return closeResult;

    const head = 'b'.repeat(40);
    const oldHead = '08e6586e576ac67cfb4b0909ae274ba1ec7b7145';
    const pr: PrInfo = {
      number: 59615,
      head,
      title: 'fix(sim): repair changed-tsc test fixtures in PR #59615',
      author: 'fixture',
      state: 'OPEN',
      base: 'main',
      draft: false,
      files: [
        'src/kit/fleet-conductor/graph-nodes.test.ts',
      ],
    };
    const baseReceipt: Receipt = {
      head,
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-59615-PROOF.sim.test.ts'],
    };

    const cases: ReadonlyArray<{
      name: string;
      receipt: Receipt | null;
      olderHead: string | null;
      fail: number;
      action: string;
      cls: string | undefined;
    }> = [
      { name: 'green', receipt: baseReceipt, olderHead: null, fail: 0, action: 'land', cls: undefined },
      { name: 'missing', receipt: null, olderHead: null, fail: 0, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, olderHead: oldHead, fail: 0, action: 'refuse', cls: 'stale-head' },
      { name: 'red', receipt: { ...baseReceipt, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'pregate-red' },
      { name: 'conflict', receipt: { ...baseReceipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, olderHead: null, fail: 0, action: 'refuse', cls: 'merge-conflict' },
      { name: 'focused-fail', receipt: baseReceipt, olderHead: null, fail: 1, action: 'refuse', cls: 'baseline-failing-focused' },
    ];

    for (const row of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-25T03:48:00Z'),
        stateRoot: join(ctx.universeRoot, row.name),
        mode: 'live',
        dry: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (number, wanted) => (number === pr.number && row.receipt && row.receipt.head === wanted ? row.receipt : null),
        olderReceiptHead: () => row.olderHead,
        focused: () => ({ pass: 1, fail: row.fail }),
        security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); },
        post: () => {},
        record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || decision?.action !== row.action || decision?.cls !== row.cls) {
        return {
          ok: false,
          reason: 'Unexpected landing decision',
          diff: JSON.stringify({ case: row.name, decision, error: result.error }),
        };
      }
      ctx.recorder.event('land.repair.59615.admission', { case: row.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
