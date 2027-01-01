import { expect, test } from 'bun:test';
import { GuestTurns } from './guest-turns.js';

const soon = () => new Promise<void>((go) => { setTimeout(go, 5); }); // wait-reason: the line moves
/** Wishes that go on until they are ended by name. */
function hall() {
  const turns = new GuestTurns(), begun: string[] = [], ends = new Map<string, () => void>(), ahead = new Map<string, number[]>();
  const come = (name: string, weight = 1, most?: number, back?: AbortSignal) => { ahead.set(name, []); return turns.run(name[0]!, weight, (n) => ahead.get(name)!.push(n), () => { begun.push(name); return new Promise<void>((go) => ends.set(name, go)); }, most, back); };
  return { begun, ahead, come, end: async (name: string) => { ends.get(name)!(); await soon(); } };
}

test('three at once; then the device served longest ago, and whoever comes with one wish is not behind ten of another', async () => {
  const { begun, ahead, come, end } = hall();
  for (const name of ['a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'b2', 'c1']) void come(name); await soon();
  expect(begun).toEqual(['a1', 'a2', 'a3']); expect(ahead.get('c1')!.at(-1)).toBe(4); expect(ahead.get('a4')!.at(-1)).toBe(5);
  for (const name of ['a1', 'a2', 'a3', 'b1', 'c1', 'a4']) await end(name);
  expect(begun).toEqual(['a1', 'a2', 'a3', 'b1', 'c1', 'a4', 'b2', 'a5']); expect(ahead.get('c1')).toEqual([4, 3]);
});

test('a heavy wish waits for room and is not overtaken; one that breaks frees its place', async () => {
  const { begun, come, end } = hall(), turns = new GuestTurns();
  for (const [name, weight] of [['a1', 2], ['b1', 2], ['c1', 1]] as const) void come(name, weight); await soon();
  expect(begun).toEqual(['a1']); await end('a1'); expect(begun).toEqual(['a1', 'b1', 'c1']);
  await expect(turns.run('a', 3, () => {}, async () => { throw new Error('broke'); })).rejects.toThrow('broke');
  expect(await turns.run('b', 3, () => {}, async () => {})).toBe(true);
});

test('nobody stands in line for ever', async () => {
  const { begun, come, end } = hall(); void come('a1', 3); expect(await come('b1', 1, 20)).toBe(false);
  await end('a1'); expect(begun).toEqual(['a1']); void come('c1'); await soon(); expect(begun).toEqual(['a1', 'c1']);
});

test('whoever goes away while he waits frees his place at once, and a heavy one no longer holds those behind him', async () => {
  const { begun, ahead, come, end } = hall(), heavy = new AbortController(), gone = new AbortController(); gone.abort();
  void come('a1', 2); const big = come('b1', 2, undefined, heavy.signal); void come('c1'); void come('d1'); await soon();
  expect([begun, ahead.get('c1')!.at(-1), ahead.get('d1')!.at(-1)]).toEqual([['a1'], 2, 3]); // one place is free, but the heavy one is first
  heavy.abort(); expect(await big).toBe(false); await soon(); expect(begun).toEqual(['a1', 'c1']); expect(ahead.get('d1')!.at(-1)).toBe(2);
  expect(await come('e1', 1, undefined, gone.signal)).toBe(false); await end('a1'); expect(begun).toEqual(['a1', 'c1', 'd1']);
  void come('b2', 1, undefined, heavy.signal); void come('f1'); await soon(); expect(begun).toEqual(['a1', 'c1', 'd1', 'f1']);
});
