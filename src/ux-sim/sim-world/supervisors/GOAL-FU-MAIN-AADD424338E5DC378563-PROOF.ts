// Candidate eligibility and ordering, entered through the fleet conductor's shipped selector.
import { pickCandidates } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-AADD424338E5DC378563-PROOF',
  title: 'Candidate eligibility and repair precedence',
  async run(ctx) {
    const items = [
      { id: 'X-P1', priority: 'P1', status: 'yellow', doneCriterion: '' },
      { id: 'X-P0', priority: 'P0', status: 'yellow', doneCriterion: '' },
      { id: 'DOCS-A', priority: 'P0', status: 'yellow', doneCriterion: '' },
      { id: 'X-EV', priority: 'P0', status: 'yellow', doneCriterion: 'proof: eln sim run ops/X-EV (sim 장면 PR #7)' },
      { id: 'X-PLANNED', priority: 'P1', status: 'yellow', doneCriterion: 'see eln sim run ops/X-PLANNED' },
      { id: 'X-TAKEN', priority: 'P0', status: 'yellow', doneCriterion: '' },
      { id: 'X-GREEN', priority: 'P0', status: 'green', doneCriterion: '' },
      { id: 'LAND-REPAIR-42432', priority: 'P0', status: 'yellow', doneCriterion: '' },
    ];
    const policy = loadFleetConductorPolicy();
    const select = (limit: number) => pickCandidates('0.4.5', items, new Set(['X-TAKEN']), policy, limit, 0)
      .map(({ id, kind, world }) => [id, kind, world]);
    const observed = { first: select(10), repeat: select(10), cap: select(1), zero: select(0), empty: pickCandidates('0.4.5', [], new Set(), policy, 10, 0) };
    const expected = {
      first: [['LAND-REPAIR-42432', 'land-repair', 'land'], ['X-P0', 'implement', 'ops'], ['X-P1', 'implement', 'ops'], ['X-PLANNED', 'implement', 'ops']],
      repeat: [['LAND-REPAIR-42432', 'land-repair', 'land'], ['X-P0', 'implement', 'ops'], ['X-P1', 'implement', 'ops'], ['X-PLANNED', 'implement', 'ops']],
      cap: [['LAND-REPAIR-42432', 'land-repair', 'land']], zero: [], empty: [],
    };
    ctx.recorder.event('fleet.candidates.synthetic-board', { items, taken: ['X-TAKEN'], observed });
    const bad = (Object.keys(expected) as Array<keyof typeof expected>).filter(k => JSON.stringify(observed[k]) !== JSON.stringify(expected[k]));
    return bad.length ? { ok: false, reason: 'candidate selection differs from literal expectations', diff: bad.map(k => `${k}: ${JSON.stringify(observed[k])} != ${JSON.stringify(expected[k])}`).join(' · ') } : { ok: true };
  },
}];
