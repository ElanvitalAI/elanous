import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as hostHeal } from './GOAL-HOST-SELF-HEAL-ACT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54085-PROOF',
  title: 'The merged host-heal scene runs and the land tick requires a green receipt for its head',
  async run(ctx) {
    const hostResult = await hostHeal[0]!.run(ctx);
    if (!hostResult.ok) return { ok: false, reason: 'Merged host-heal scene failed', diff: JSON.stringify(hostResult) };

    // Synthetic receipts exercise admission; they do not assert that a real pregate ran.
    const oldHead = '6b38d80cfb88af046178e63c66c4f6eb19c72730';
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 54085, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Repair host-heal scene', author: 'fixture',
      files: ['src/ux-sim/sim-world/supervisors/GOAL-HOST-SELF-HEAL-ACT-PROOF.ts'] };
    const cases = [
      { name: 'conflict', receiptHead: head, red: { failed: [{ name: 'merge-main', exit: 1 }] }, action: 'refuse', cls: 'merge-conflict' },
      { name: 'red', receiptHead: head, red: { failed: [{ name: 'changed-tsc', exit: 1 }] }, action: 'refuse', cls: 'pregate-red' },
      { name: 'stale', receiptHead: oldHead, red: undefined, action: 'refuse', cls: 'stale-head' },
      { name: 'green', receiptHead: head, red: undefined, action: 'land', cls: undefined },
    ];
    for (const fixture of cases) {
      const receipt: Receipt = { head: fixture.receiptHead, dir: ctx.universeRoot, rawDir: ctx.universeRoot,
        host: 'fixture', focused: ['host-heal-proof.test.ts'], ...(fixture.red ? { red: fixture.red } : {}) };
      const deps: LandDeps = {
        now: () => new Date('2026-12-24T00:00:00Z'), stateRoot: join(ctx.universeRoot, fixture.name),
        mode: 'live', dry: true, slots: 1, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === pr.number && receipt.head === wanted ? receipt : null,
        olderReceiptHead: () => fixture.name === 'stale' ? oldHead : null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions[0];
      ctx.recorder.event('land.repair.54085', { case: fixture.name, decision, error: tick.error });
      if (tick.error || decision?.action !== fixture.action || decision?.cls !== fixture.cls || decision?.head !== head) {
        return { ok: false, reason: `Unexpected ${fixture.name} landing decision`, diff: JSON.stringify({ decision, error: tick.error }) };
      }
    }
    return { ok: true };
  },
}];
