import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';
import { replay } from './heal-fix-unmeasured-train-checks-2612222357.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53472-PROOF',
  title: 'An expired unmeasured check retries and landing requires a matching green receipt',
  async run(ctx) {
    const queue = await replay(join(ctx.universeRoot, 'queue'));
    const wake = queue.events.find(e => e.event === 'train.unpark' && e.why === 'cheap-check wait expired');
    const retry = queue.events.find(e => e.event === 'train.check' && e.verdict === 'unmeasured' && wake && Number(e.time) >= Number(wake.time));
    if (JSON.stringify(queue.landed) !== '[46956]' || !wake || JSON.stringify(retry?.cars) !== '[46955]') {
      return { ok: false, reason: 'The unmeasured car did not retry while the next car landed', diff: JSON.stringify(queue) };
    }

    const head = 'b'.repeat(40), oldHead = '0a2d5685979da40b3cca3039dc5e805e2d564a8b';
    const pr: PrInfo = { number: 53472, head, title: 'Unmeasured train checks', author: 'fixture',
      state: 'OPEN', base: 'main', draft: false, files: ['src/land-graph/train/queue.ts'] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/land-graph/train/unmeasured-expiry.sim.test.ts'] };
    const cases = [
      { name: 'green', stored: receipt, action: 'land', cls: undefined },
      { name: 'stale', stored: { ...receipt, head: oldHead }, action: 'refuse', cls: 'stale-head' },
      { name: 'red', stored: { ...receipt, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }, action: 'refuse', cls: 'pregate-red' },
      { name: 'conflict', stored: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, action: 'refuse', cls: 'merge-conflict' },
    ];
    for (const fixture of cases) {
      const deps: LandDeps = {
        now: () => new Date('2026-12-24T00:00:00Z'), stateRoot: join(ctx.universeRoot, fixture.name),
        mode: 'live', dry: true, slots: 1, listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === pr.number && fixture.stored.head === wanted ? fixture.stored : null,
        olderReceiptHead: () => fixture.stored.head === oldHead ? oldHead : null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('Dry tick attempted to land'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps), decision = result.decisions[0];
      if (result.error || decision?.action !== fixture.action || decision?.cls !== fixture.cls) {
        return { ok: false, reason: 'Unexpected landing decision', diff: JSON.stringify({ case: fixture.name, decision, error: result.error }) };
      }
      ctx.recorder.event('land.repair.admission', { case: fixture.name, action: decision.action, cls: decision.cls });
    }
    return { ok: true };
  },
}];
