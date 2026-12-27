// The browser proof must load and run after merging main. The land tick below uses simulated receipts;
// it does not claim that the remote PR has already received a green pregate.
import { LandWorld } from '../../land-graph-world.js';
import { simWorldScenarios as browserProof } from './GOAL-BROWSER-RECIPE-WEAVE-NODES-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53635-PROOF',
  title: 'The merged browser proof runs and landing requires a green receipt for the current head',
  async run(ctx) {
    // C1/E1: enter the actual browser proof, including both full-play assertions and interval paths.
    const proof = await browserProof[0]!.run(ctx);
    if (!proof.ok) return proof;

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 53635, head: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', receiptHead: undefined });
      await world.tick();
      if (world.lastClass(53635) !== 'no-receipt' || world.merges.size)
        return simWorldFailure('A missing receipt did not prevent landing');
      pr.receiptHead = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      await world.tick();
      if (world.lastClass(53635) !== 'stale-head' || world.merges.size)
        return simWorldFailure('An old head receipt did not prevent landing');
      pr.receiptHead = pr.head;
      pr.focused = { pass: 5, fail: 1 };
      await world.tick();
      if (world.lastClass(53635) !== 'baseline-failing-focused' || world.merges.size)
        return simWorldFailure('A failing focused run did not prevent landing');
      pr.focused = { pass: 6, fail: 0 };
      await world.tick();
      await world.tick();
      if (world.merges.get(53635) !== 1 || world.violations.length)
        return simWorldFailure(JSON.stringify(world.ledger()), 'A green same-head receipt did not land exactly once');
      ctx.recorder.event('land-repair-53635', { missing: 'no-receipt', stale: 'stale-head', red: 'baseline-failing-focused', merges: world.merges.get(53635) });
    } finally { world.dispose(); }

    const conflict = new LandWorld(ctx.seed, { landResult: () => ({ rc: 7, text: 'STOP merge rc=1' }) });
    try {
      conflict.add({ number: 53635 });
      await conflict.tick();
      if (conflict.lastClass(53635) !== 'merge-conflict' || conflict.merges.size)
        return simWorldFailure('A merge conflict did not prevent landing');
    } finally { conflict.dispose(); }
    return { ok: true };
  },
}];
