import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { readLedger, tickLand } from '../../../land-graph/land-graph.js';
import { TrainWorld } from './train-desk.js';
import type { SimWorldScenario } from '../types.js';

/** Real land ticks and ledger; only PRs, receipts, and clock are simulated. */
export async function runNotSeenProof() {
  const w = new TrainWorld(() => ({ mins: 30, end: 'merge' }), 20);
  try {
    w.addPr(81101); w.addPr(81102);
    const pass = async () => {
      let ms = 0;
      const base = w.deps({ desk: true, clock: () => ms });
      return tickLand({ ...base, decideBudgetSec: 1, receipt: (n, h) => { ms += 2000; return base.receipt(n, h); } });
    };
    const first = await pass();
    assert.equal(first.decisions.find(d => d.pr === 81102)?.why, 'decide budget 1 s spent · re-decide next tick');
    assert.equal(readLedger(w.stateRoot).filter(r => r.pr === 81102 && r.event === 'not-seen').length, 1);
    // A new PR consumes the second pass's budget before the same head is reached.
    const target = w.prs.get(81102)!; w.prs.delete(81102); w.addPr(81100); w.prs.set(81102, target);
    const second = await pass();
    assert.equal(second.decisions.find(d => d.pr === 81102)?.why, 'decide budget 1 s spent · re-decide next tick');
    const rows = readLedger(w.stateRoot).filter(r => r.pr === 81102 && r.event === 'not-seen');
    assert.equal(rows.length, 2);
    assert.ok(rows.every(r => r.head === target.head && r.action === undefined));
    return { ok: true as const };
  } finally { rmSync(w.dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-6E6CAAA9E048695F9E27-PROOF',
  title: 'Two budget-exhausted passes each record a not-seen row',
  run: () => runNotSeenProof(),
}];
