import { runIsolationHardcodeGate } from '../../../../scripts/ci-isolation-hardcode-gate.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49300-PROOF',
  title: 'The isolation gate passes and the landing tick requires a green receipt for the repaired head',
  async run(ctx) {
    const errors: string[] = [];
    const gate = runIsolationHardcodeGate({ args: [], log: () => {}, error: message => errors.push(message) });
    if (gate !== 0 || errors.length) return { ok: false, reason: 'Full-tree isolation gate failed', diff: errors.join('\n') };

    // The receipt cases are simulated; the parent must still run pregate on the actual new head.
    const oldHead = '1d4320e62c55de03232af0d823cb10ad078a6838';
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 49300, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Isolation gate repair', author: 'fixture', files: ['scripts/ci-isolation-hardcode-gate.test.ts'] };
    let receiptHead = oldHead;
    let failed: { name: string; exit: number }[] = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-23T12:00:00Z'), stateRoot: ctx.universeRoot, mode: 'shadow', slots: 1,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, requested) => number === 49300 && requested === receiptHead ? {
        head: requested, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
        focused: ['scripts/ci-isolation-hardcode-gate.test.ts'],
        ...(failed.length ? { red: { failed } } : {}),
      } : null,
      olderReceiptHead: (number, requested) => number === 49300 && requested !== receiptHead ? receiptHead : null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('Unexpected live landing'); }, post: () => {}, record: () => {},
      decideBudgetSec: 180, orderPriority: /\bp0\b/u,
    };
    const stale = (await tickLand(deps)).decisions[0];
    receiptHead = head;
    failed = [{ name: 'merge-main', exit: 1 }];
    const conflict = (await tickLand(deps)).decisions[0];
    failed = [{ name: 'rules-and-ratchets', exit: 1 }];
    const red = (await tickLand(deps)).decisions[0];
    failed = [];
    const green = (await tickLand(deps)).decisions[0];
    const observed = { stale: stale?.cls, conflict: conflict?.cls, red: red?.cls, green: green?.action, head: green?.head };
    ctx.recorder.event('land.repair.49300', observed);
    return stale?.cls === 'stale-head' && conflict?.cls === 'merge-conflict' && red?.cls === 'pregate-red'
      && green?.action === 'land' && green.head === head
      ? { ok: true } : { ok: false, reason: 'Unexpected landing decision', diff: JSON.stringify(observed) };
  },
}];
