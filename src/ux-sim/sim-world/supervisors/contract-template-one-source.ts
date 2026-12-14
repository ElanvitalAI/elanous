import { isDeepStrictEqual } from 'node:util';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { loadRepairCellPolicy, planRepairCells } from '../../../land-graph/repair-cell.js';
import type { SimWorldScenario } from '../types.js';

export async function replayRepairContract(): ReturnType<SimWorldScenario['run']> {
  const proof = { kind: 'sim', ref: 'supervisors/ORIGINAL-GOAL-PROOF', status: 'exists' } as const;
  const original: GoalContract = {
    contract: 'goal-contract@1',
    goal: 'ORIGINAL-GOAL',
    core: [{ id: 'C1', claim: 'The original behavior holds', security4: 'none', proof }],
    sim: { device: 'supervisors', status: 'exists' },
    edges: [{ id: 'E1', case: 'A second delivery arrives', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'Replay the second delivery', proof }],
  };
  const [repair] = planRepairCells([{
    pr: {
      number: 501, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN',
      title: 'Original goal', author: 'fixture', files: [],
      body: ['칸: ORIGINAL-GOAL', '## CONTRACT', '```yaml', JSON.stringify(original), '```'].join('\n'),
    },
    cls: 'merge-conflict', why: 'Both branches changed this behavior', finisher: null,
  }], [], new Set(), loadRepairCellPolicy());
  const actual = repair?.kind === 'add' ? repair.input.contract : undefined;
  return isDeepStrictEqual(actual, original)
    ? { ok: true }
    : { ok: false, reason: 'Repair lost the original contract or scene', diff: JSON.stringify(actual) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONTRACT-TEMPLATE-ONE-SOURCE',
  title: 'A repair cell keeps the original goal evidence',
  run: replayRepairContract,
}];
