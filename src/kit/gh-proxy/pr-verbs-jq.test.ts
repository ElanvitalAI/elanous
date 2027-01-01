import { expect, test } from 'bun:test';
import { liveJq, prRestAnswer, prRestPlan } from './pr-verbs-rest.js';

const ran = (value: unknown) => ({ status: 0, stdout: Buffer.from(JSON.stringify(value)), stderr: Buffer.alloc(0) });
const open = { number: 7, state: 'open', merged: false, merged_at: null, closed_at: null, title: 'null' };

test('an open PR has no merge time: the answer is an empty line, as gh prints it, not the word null', () => {
  const plan = prRestPlan(['pr', 'view', '7', '--json', 'mergedAt', '--jq', '.mergedAt'], { jq: liveJq })!;
  expect(prRestAnswer(plan, [ran(open)])?.stdout.toString()).toBe('\n');
  const merged = prRestAnswer(plan, [ran({ ...open, merged: true, merged_at: '2026-12-29T00:00:00Z' })]);
  expect(merged?.stdout.toString()).toBe('2026-12-29T00:00:00Z\n');
});

test('each value prints as gh prints it (measured with gh on 12-29)', () => {
  const json = JSON.stringify(open);
  for (const [program, out] of [['.merged_at,.number', '\n7\n'], ['[.merged_at]', '[null]\n'], ['.merged', 'false\n'], ['.title', 'null\n'], ['.nope', '\n'],
    ['empty', ''], ['def f: .number; f', '7\n'], ['.number # the number', '7\n'], ['.number/2', null], ['.[', null]] as const) expect([program, liveJq(program, json)]).toEqual([program, out]);
});
