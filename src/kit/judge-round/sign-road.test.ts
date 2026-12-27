import { expect, test } from 'bun:test';
import { roundReadMemo, readRoundRoad } from './sign-road.js';
import { tickRead } from '../tick-clock/index.js';

test('a sign-road key is read once in a round, also when its read failed', () => {
  const memo = roundReadMemo<number>(); let calls = 0;
  expect(memo.read('pr:1:head', () => ++calls)).toBe(1);
  expect(memo.read('pr:1:head', () => ++calls)).toBe(1);
  const broken = (): number => { calls++; throw new Error('head unavailable'); };
  expect(() => memo.read('pr:2:head', broken)).toThrow('head unavailable');
  expect(() => memo.read('pr:2:head', broken)).toThrow('head unavailable');
  expect(calls).toBe(2);
});

test('one failed read stops nobody, others get their turn between two reads, and the limit ends the reading', async () => {
  const order: string[] = []; let turns = 0;
  const made = await readRoundRoad([() => { order.push('git'); setImmediate(() => turns++); }, () => { throw new Error('head unavailable'); }, () => order.push('gh')]);
  expect(order).toEqual(['git', 'gh']); expect(made).toBe(3); expect(turns).toBe(1);
  let now = 0; const slow = (): void => { now += 40; };
  expect(await readRoundRoad([slow, slow, slow, slow], 100, () => now)).toBe(3);
});

test('an answer that came while the loop was held is taken, and one that never comes still ends', async () => {
  const hold = (ms: number): void => { const until = Date.now() + ms; while (Date.now() < until) { /* a synchronous read */ } };
  const held = tickRead(50, () => new Promise<string>(resolve => setTimeout(() => setTimeout(() => resolve('arrived'), 1), 10))); // wait: the answer needs two turns of the loop
  hold(400);
  expect(await held).toBe('arrived');
  await expect(tickRead(30, () => new Promise<string>(() => {}))).rejects.toThrow('tick budget exhausted');
});
