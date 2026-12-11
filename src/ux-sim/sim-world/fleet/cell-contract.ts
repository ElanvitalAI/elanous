// FLEET-CONDUCTOR-SPOT-GOAL-CONTRACT: the complete goal-contract@1 a fleet scene's board cell carries (the cell door asks every code
// cell for one) — the conductor embeds it as the goal's ## CONTRACT, and refuses a cell without one before any launch.
import type { GoalContract } from '../../../kit/goal-contract/index.js';

export const simCellContract = (id: string): GoalContract => {
  const proof = { kind: 'sim' as const, ref: `fleet/${id}`, status: 'new' as const };
  return {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: `${id} meets its done-when`, security4: 'none', proof }],
    sim: { device: 'fleet', status: 'exists' },
    edges: [{ id: 'E1', case: `${id}: input outside the done-when keeps today's result`, expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: `A synthetic event reaches ${id}'s real entry point`, proof }],
  };
};
