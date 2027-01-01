import { expect, test } from 'bun:test';
import type { GoalContract } from '../goal-contract/index.js';
import { reviewSceneRows } from './scene-row-review.js';

const scene = { kind: 'sim', ref: 'supervisors/MISSING-PROOF', status: 'new' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'The first promise', security4: 'none', proof: scene }],
  edges: [{ id: 'E1', case: 'The second promise', expect: 'pinned', proof: scene }],
  universe: [{ id: 'U1', universe: 'test', event: 'The third promise', proof: scene }],
};

test('unrun scene rows remain explicitly unmeasured without hiding existing answers', async () => {
  const answers: Record<string, string> = { E1: 'by scene proof already accepted' };
  const passed = await reviewSceneRows(contract, { passedProofs: new Set() }, [], undefined, undefined, {}, 'CELL', undefined, undefined, undefined, undefined, answers);
  expect([...passed]).toEqual([]);
  expect(answers).toEqual({ C1: 'not measured: scene proof has not passed', E1: 'by scene proof already accepted', U1: 'not measured: scene proof has not passed' });
});
