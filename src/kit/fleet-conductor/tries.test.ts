import { expect, test } from 'bun:test';
import { inHeadOrder, sameCause, triesText, wayFor, waysTaken, type PrReds, type RedHead } from './tries.js';

const P = { anotherWayAt: 3, personAfterWays: 2, textMax: 1500 };
const red = (i: number, names: string[]): RedHead => ({ head: `${i}`.repeat(40), at: i * 1_000, names });
const of = (...reds: RedHead[]): PrReds => ({ reds, present: true });

test('the same names count, whatever their order and line numbers; another name ends the row', () => {
  expect(sameCause(of(red(4, ['a.ts(9,1): error TS1: x', 'b']), red(3, ['b', 'a.ts(7,2): error TS1: x']), red(2, ['b']))).times).toBe(2);
});

test('a red without names is no try: it neither counts nor breaks the row', () => {
  expect(sameCause(of(red(4, ['b']), red(3, []), red(2, ['b']), red(1, ['b']))).times).toBe(3);
  expect(sameCause(of(red(4, []), red(3, ['b']), red(2, ['b']), red(1, ['b']))).times).toBe(0);
});

test('nothing is counted for a head that has no result yet', () => {
  expect(sameCause({ ...of(red(3, ['b']), red(2, ['b']), red(1, ['b'])), present: false }).times).toBe(0);
});

test('from the third time on the ways that were taken decide, not the number of old reds', () => {
  expect([1, 2, 3, 9].map(n => wayFor(n, 0, P))).toEqual(['on', 'on', 'cause-first', 'cause-first']);
  expect([1, 2, 3].map(taken => wayFor(9, taken, P))).toEqual(['smaller-cut', 'person', 'person']);
});

test('a way is taken once a newer head is red for the same cause, or its body found nothing to change', () => {
  const row = { cause: 'c', given: [{ way: 'cause-first' as const, head: 'h1', batch: 'b1' }, { way: 'smaller-cut' as const, head: 'h2', batch: 'b2' }] };
  const taken = (cause: string, head: string, nothing = '') => waysTaken(row, { cause, head }, b => b === nothing).map(x => x.way);
  expect(taken('c', 'h3')).toEqual(['cause-first', 'smaller-cut']);
  expect(taken('c', 'h2')).toEqual(['cause-first']);
  expect(taken('c', 'h2', 'b2')).toEqual(['cause-first', 'smaller-cut']);
  expect(taken('other', 'h3')).toEqual([]);
  expect(waysTaken(undefined, { cause: 'c', head: 'h' }, () => true)).toEqual([]);
});

test('heads stand in the order of the pull request; one that git does not know keeps its place, and the present head is first', () => {
  const [a, b, c, d] = [1, 2, 3, 4].map(i => red(i, ['x'])) as [RedHead, RedHead, RedHead, RedHead];
  expect(inHeadOrder([a, d, c, b], [d.head, b.head, a.head], undefined)).toEqual([d, b, c, a]);
  expect(inHeadOrder([a, c, b], [], c.head)).toEqual([c, a, b]);
});

test('one line per head, newest first: what the body did, what it changed, and bodies that pushed nothing', () => {
  const b = (at: number, bodyLastLine: string, goal = 'G') => ({ at: new Date(at).toISOString(), outcomes: [{ goal, reason: '', bodyLastLine }] });
  const text = triesText('G', of(red(3, ['b']), red(2, ['b']), red(1, ['a', 'b'])), [b(1_500, 'removed a'), b(2_500, 'raised the wait'), b(2_600, 'other goal', 'H'), b(3_500, 'gave up')], 1500);
  expect(text.split('\n')).toEqual(['- no new head since: 1 more body ended · the last one: gave up',
    `- ${'3'.repeat(12)}: 1 failing, the same as before (b) · the body before it: raised the wait`,
    `- ${'2'.repeat(12)}: 2 failing became 1 (b) · the body before it: removed a`, `- ${'1'.repeat(12)}: 2 failing (a and 1 more)`]);
});

test('the line that hands a commit over is no account of what was done', () => {
  const at = new Date(1_500).toISOString(), text = triesText('G', of(red(2, ['b']), red(1, ['a'])), [{ at, outcomes: [{ goal: 'G', reason: 'CAPSULE_SHIP G head=1', bodyLastLine: 'CHILD_RESULT G pr=1' }] }], 1500);
  expect(text.split('\n')[0]).toBe(`- ${'2'.repeat(12)}: 1 failing, not the same as before (b)`);
});

test('the text ends at a whole line under its limit', () => {
  const text = triesText('G', of(...[9, 8, 7, 6, 5, 4, 3, 2].map(i => red(i, ['x'.repeat(400), 'y']))), [], 500);
  expect(text.length).toBeLessThanOrEqual(500);
  expect(text.split('\n').every(l => l.startsWith('- '))).toBe(true);
  expect(text).toStartWith(`- ${'9'.repeat(12)}`);
});
