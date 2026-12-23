import { expect, test } from 'bun:test';
import { loadFleetConductorPolicy } from './graph-nodes.js';
import { writeGoal } from './index.js';

const policy = loadFleetConductorPolicy();
const kinds = Object.keys(policy.templates).filter(kind => kind !== 'rules');

test('the policy has its goal templates', () => expect(kinds).toEqual(expect.arrayContaining(['sim-scene', 'main-red', 'implement', 'land-repair'])));
test.each(kinds)('a %s goal carries the five checks once, whole', kind => {
  const goal = writeGoal({ id: 'SIM-CELL', version: '9.9.9', priority: 'P1', title: 't', done: 'd', world: 'fleet', kind }, 'brief', policy);
  for (const line of ['1. Repeated state:', '2. A failure is not a success:', '3. Edges:', '4. The test runs the real path:', '5. The other paths too:']) expect(goal.split(line)).toHaveLength(2);
});
// 12-23: ten of 32 failed repairs had their commit and stopped the push hook themselves, because the goal forbade a check over the whole repository.
test.each(kinds)('a %s goal forbids a whole check of the body, not the one of the push hook', kind => {
  const goal = writeGoal({ id: 'SIM-CELL', version: '9.9.9', priority: 'P1', title: 't', done: 'd', world: 'fleet', kind }, 'brief', policy);
  expect(goal).toContain('start no whole-repo tsc of your own');
  expect(goal).toContain('let it finish and never stop it');
});
