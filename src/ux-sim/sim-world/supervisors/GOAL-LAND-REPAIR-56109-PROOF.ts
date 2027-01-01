import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as hostRepairScenes } from './land-repair-50756-rest-remaining-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56109-PROOF',
  title: 'Host repairs survive main and landing requires a green receipt for the current head',
  async run(ctx) {
    // This exercises the real repair selector and landing entrypoint with simulated external evidence.
    const hostRepair = await hostRepairScenes[0]!.run(ctx);
    if (!hostRepair.ok) return hostRepair;

    const oldHead = 'a'.repeat(40), head = 'b'.repeat(40);
    const pr: PrInfo = { number: 56109, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Repair host readiness', author: 'fixture', files: ['src/kit/host-readiness/normalize.ts'] };
    const cases = [
      { name: 'missing', receiptHead: null, failure: null, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receiptHead: oldHead, failure: null, action: 'refuse', cls: 'stale-head' },
      { name: 'typecheck', receiptHead: head, failure: 'changed-tsc', action: 'refuse', cls: 'pregate-red' },
      { name: 'conflict', receiptHead: head, failure: 'merge-main', action: 'refuse', cls: 'merge-conflict' },
      { name: 'green', receiptHead: head, failure: null, action: 'land', cls: undefined },
    ] as const;
    for (const item of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-28T00:00:00Z'), stateRoot: join(ctx.universeRoot, item.name), mode: 'shadow', slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, current) => number === 56109 && current === item.receiptHead ? {
          head: current, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/kit/host-readiness/gap-loop.test.ts'],
          ...(item.failure ? { red: { failed: [{ name: item.failure, exit: 1 }] } } : {}),
        } : null,
        olderReceiptHead: (number, current) => number === 56109 && item.receiptHead && current !== item.receiptHead ? item.receiptHead : null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Unexpected live landing'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions[0];
      if (result.error || decision?.action !== item.action || decision?.cls !== item.cls || decision?.head !== head) {
        return { ok: false, reason: `Unexpected landing decision for ${item.name}`, diff: JSON.stringify(result) };
      }
    }
    ctx.recorder.event('land.repair.56109', { cases: cases.map(item => item.name) });
    return { ok: true };
  },
}];
