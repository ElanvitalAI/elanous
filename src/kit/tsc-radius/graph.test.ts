// TSC-RADIUS graph — Tarjan · reverse layers · closure bitsets · shard plans · chain cuts on a hand-drawn graph. Literal expectations.
import { expect, test } from 'bun:test';
import { buildGraph, closureBits, largestSccWithLeaves, naiveShards, planShards, rankChainCuts, reverseLayers, sccOf } from './graph.js';

// a → b → c → a (tangle of 3) · c → d · e → d · f → g · h → b · i → e (i, h, f: roots)
const EDGES: Record<string, string[]> = { a: ['b'], b: ['c'], c: ['a', 'd'], d: [], e: ['d'], f: ['g'], g: [], h: ['b'], i: ['e'] };
const g = buildGraph(Object.keys(EDGES), (f) => EDGES[f]!);

test('SCC: the a-b-c tangle is one component, everything else alone', () => {
  const { comp, size } = sccOf(g);
  expect(comp[g.index.get('a')!]).toBe(comp[g.index.get('c')!]!);
  expect(size.slice().sort((x, y) => y - x)).toEqual([3, 1, 1, 1, 1, 1, 1]);
});

test('reverse BFS layers from d: importers by hop distance', () => {
  expect(Object.fromEntries(reverseLayers(g, ['d']))).toEqual({ d: 0, c: 1, e: 1, b: 2, i: 2, a: 3, h: 3 });
  expect(Object.fromEntries(reverseLayers(g, ['d'], 1))).toEqual({ d: 0, c: 1, e: 1 });
});

test('closure sizes: entering the tangle loads it whole', () => {
  const cb = closureBits(g);
  expect(['h', 'a', 'f', 'i', 'd'].map((f) => cb.sizeOfFile(f))).toEqual([5, 4, 2, 3, 1]);
});

test('shards: roots sharing a closure go together; naive split pays the overlap twice', () => {
  const roots = ['a', 'h', 'b', 'f'];
  const smart = planShards(g, roots, 2);
  expect(smart).toEqual({ shards: [['a', 'b', 'h'], ['f']], programFiles: [5, 2], totalLoaded: 7, unionFiles: 7 });
  const naive = naiveShards(g, roots, 2);
  expect(naive).toEqual({ shards: [['a', 'b'], ['f', 'h']], programFiles: [4, 7], totalLoaded: 11, unionFiles: 7 });
});

test('chain cuts: one leaf inside the tangle dissolves it (b: highest fanIn×fanOut first)', () => {
  expect(largestSccWithLeaves(g, new Set())).toBe(3);
  expect(largestSccWithLeaves(g, new Set([g.index.get('c')!]))).toBe(1);
  expect(rankChainCuts(g, 3, 9)).toEqual([{ file: 'b', fanIn: 2, fanOut: 1, before: 3, after: 1 }]);
});
