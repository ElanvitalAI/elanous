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
