import { fleetHandoffEvidence } from './land-repair-50119-fleet-handoff.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66718-PROOF',
  title: 'Fleet promotion retains both cleanup records',
  async run(ctx) {
    const observed = await fleetHandoffEvidence(ctx.universeRoot);
    const expected = { calls: ['subagent', 'child:L2b:false'], state: 'done', left: ['/cow (busy)', '/worktree (locked)'], worktreesLeft: 2, promotedFrom: 'L2b', attemptBurned: false };
    ctx.recorder.event('fleet-handoff', { observed, expected });
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, reason: 'fleet handoff changed', diff: JSON.stringify({ observed, expected }) };
  },
}];
