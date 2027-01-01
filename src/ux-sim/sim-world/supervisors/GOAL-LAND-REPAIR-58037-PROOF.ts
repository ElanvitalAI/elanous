import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as original } from './core-findings-els-rest-c3.js';

// The review and receipt are simulated; this does not assert a live review or landing.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58037-PROOF',
  title: 'POOL assignment remains safe and a reviewed repaired head reaches landing',
  async run(ctx) {
    const originalResult = await original[0]!.run(ctx);
    if (!originalResult.ok) return originalResult;
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 58037, head, title: 'POOL WIP repair', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: ['src/seat/seat-assign.ts'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/seat/seat-assign-pool-c3.test.ts'] };
    const seen: string[] = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-28T00:00:00Z'), stateRoot: join(ctx.universeRoot, 'land-58037'),
      mode: 'live', dry: true, slots: 1, listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, wanted) => number === 58037 && wanted === head ? receipt : null,
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      reviewHold: p => { seen.push(p.head); return { admit: true, via: 'clear', why: 'same-head pass fixture' }; },
      land: async () => { throw new Error('dry run must not land'); }, post: () => {}, record: () => {},
    };
    const result = await tickLand(deps);
    const decision = result.decisions[0];
    ctx.recorder.event('land-repair-58037', { action: decision?.action, reviewedHead: seen[0] });
    if (result.error || decision?.action !== 'land' || seen[0] !== head) return { ok: false, diff: JSON.stringify({ result, seen }) };
    return { ok: true };
  },
}];
