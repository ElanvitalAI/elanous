import { strict as assert } from 'node:assert';
import { pickCandidates } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-2BC297DB4861-PROOF',
  title: 'Nullable board priority is accepted by fleet candidate ranking',
  async run(ctx) {
    const base = loadFleetConductorPolicy();
    const policy = { ...base, board: { ...base.board, first: { cells: ['NULL', 'MISSING'], share: 1 } } };
    const items = [
      { id: 'NULL', priority: null, status: 'yellow' },
      { id: 'MISSING', status: 'yellow' },
      { id: 'KNOWN', priority: 'P0', status: 'yellow' },
    ];
    const selected = pickCandidates('0.4.27', items, new Set(), policy, 10, 0);
    assert.deepEqual(selected.map(c => [c.id, c.priority]), [['KNOWN', 'P0'], ['NULL', ''], ['MISSING', '']]);
    ctx.recorder.event('fleet.candidate-priorities', { selected: selected.map(c => [c.id, c.priority]) });
    return { ok: true };
  },
}];
