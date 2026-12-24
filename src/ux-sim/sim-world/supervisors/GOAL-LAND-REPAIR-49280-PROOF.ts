import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as hostComparison } from '../ops/fu-recovery-aa905c03c00b52c5bfc4-82.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-49280-PROOF',
  title: 'The host comparison survives the merge and landing requires a clean same-head receipt',
  async run(ctx) {
    const comparison = await hostComparison[0]!.run(ctx);
    if (!comparison.ok) return comparison;

    // These are test-universe facts, not a claim that a live pregate has run.
    const head = '749b1b5916b937e7c6cea8d444705d3c4b244ed6';
    const oldHead = '79c8ccb9cad799c66fcc938e864965666b0ff343';
    const file = 'src/ux-sim/sim-world/supervisors/GOAL-DIRECTOR-CATCH-WATCH-PROOF.sim.test.ts';
    const pr: PrInfo = { number: 49280, head, base: 'main', state: 'OPEN', draft: false,
      title: 'Compare host verdicts within the same batch and phase', author: 'fixture', files: [file] };
    const receipt: Receipt = { head, host: 'fixture', dir: ctx.universeRoot, rawDir: ctx.universeRoot, focused: [file] };
    const cases = [
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt', merges: 0 },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head', merges: 0 },
      { name: 'conflict', receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict', merges: 0 },
      { name: 'ratchet red', receipt: { ...receipt, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red', merges: 0 },
      { name: 'green', receipt, older: null, action: 'land', cls: null, merges: 1 },
    ];
    for (const row of cases) {
      let merges = 0;
      const deps: LandDeps = {
        now: () => new Date('2026-12-23T19:00:00Z'), stateRoot: ctx.universeRoot, mode: 'live', slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (_number, requestedHead) => requestedHead === head ? row.receipt : null,
        olderReceiptHead: () => row.older, reviewHold: () => null,
        focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { merges++; return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      };
      const tick = await tickLand(deps);
      const decision = tick.decisions.find(d => d.pr === 49280);
      const observed = { action: decision?.action, cls: decision?.cls ?? null, merges };
      ctx.recorder.event('land.repair.admission', { name: row.name, ...observed });
      if (observed.action !== row.action || observed.cls !== row.cls || observed.merges !== row.merges)
        return simWorldFailure(JSON.stringify({ name: row.name, observed }), 'Unexpected landing decision');
    }
    return { ok: true };
  },
}];
