import { expect, test } from 'bun:test';
import { parseGoalsText } from './fleet-cli.js';

test('parseGoalsText preserves valid mixed JSON entries in order and drops objects without goal', () => {
  const input = '["  first goal  ", {"goal":"second goal","files":["src/a.ts","src/b.ts"],"id":"goal-2"}, {"id":"missing-goal"}]';

  expect(parseGoalsText(input)).toEqual([
    { goal: 'first goal' },
    { goal: 'second goal', files: ['src/a.ts', 'src/b.ts'], id: 'goal-2' },
  ]);
});

test('parseGoalsText skips blank lines and comments in plain text', () => {
  const input = 'first goal\n\n  # comment\n  second goal  \n   \n# another comment\nthird goal';

  expect(parseGoalsText(input)).toEqual([
    { goal: 'first goal' },
    { goal: 'second goal' },
    { goal: 'third goal' },
  ]);
});

test('parseGoalsText keeps the fleet-wide past failures the conductor counted (FLEET-DECOMPOSE-FLEET-FAILURES) · a non-count is dropped', () => {
  const input = JSON.stringify([{ id: 'A', goal: 'a', cell: 'A', pastFailures: 3 }, { id: 'B', goal: 'b', pastFailures: 'x' }, { id: 'C', goal: 'c', pastFailures: 0 }]);
  expect(parseGoalsText(input)).toEqual([{ id: 'A', goal: 'a', cellId: 'A', pastFailures: 3 }, { id: 'B', goal: 'b' }, { id: 'C', goal: 'c' }]);
});

test('parseGoalsText keeps «indivisible: true» so the batch skips goal-decompose (FLEET-INDIVISIBLE-SKIP-DECOMPOSE) · any other value is dropped', () => {
  const input = JSON.stringify([{ id: 'A', goal: 'a', cell: 'A', indivisible: true }, { id: 'B', goal: 'b', indivisible: 'yes' }, { id: 'C', goal: 'c', indivisible: false }]);
  expect(parseGoalsText(input)).toEqual([{ id: 'A', goal: 'a', cellId: 'A', indivisible: true }, { id: 'B', goal: 'b' }, { id: 'C', goal: 'c' }]);
});


test('captain unit branch survives JSON dispatch and malformed values are refused', () => {
  expect(parseGoalsText(JSON.stringify([{ goal: 'test unit', base: 'abc', branch: 'OP/union-unit-1' }]))[0])
    .toMatchObject({ base: 'abc', branch: 'OP/union-unit-1' });
  for (const branch of ['', 1, false]) expect(() => parseGoalsText(JSON.stringify([{ goal: 'unit', branch }]))).toThrow('branch');
});
