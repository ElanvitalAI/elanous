import { expect, test } from 'bun:test';
import { formatStacks, parseStacks, releaseStacks, type StackDeps, type StackPair } from './stacks.js';

test('a squash-contained child closes before repair or receipt admission', () => {
  const pair = { base: 43001, child: 42986, note: '', needsMerge: false };
  const calls: string[] = [];
  const deps: StackDeps & { closeSuperseded(child: number, note: string): 'closed' } = {
    read: () => [pair],
    write: (_before, after) => { expect(after).toEqual([]); },
    baseLanded: () => true,
    retarget: () => { calls.push('retarget'); return true; },
    needsMerge: () => { calls.push('repair'); },
    green: () => { calls.push('receipt'); return true; },
    queue: { read: () => [], take: () => {}, requeue: () => { calls.push('queued'); } },
    ledger: () => {},
    closeSuperseded: (child, note) => { calls.push(`close #${child}: ${note}`); return 'closed'; },
  };

  expect(releaseStacks(deps)).toEqual({ released: [], waiting: [] });
  expect(calls).toEqual(['close #42986: Superseded: merging this PR into main would leave main unchanged.']);
});

test('a failed close stays on the stack and a descendant can retry retargeting after its base closes', () => {
  let pairs: StackPair[] = [
    { base: 43001, child: 42986, note: '', needsMerge: false },
    { base: 42986, child: 42987, note: '', needsMerge: false },
  ];
  const released: number[] = [];
  let closeFails = true;
  let retargetFails = true;
  const deps: StackDeps = {
    read: () => pairs,
    write: (_before, after) => { pairs = parseStacks(formatStacks(after)); },
    baseLanded: pr => pr === 43001,
    closeSuperseded: child => child === 42986 ? (closeFails ? 'retry' : 'closed') : 'unchanged',
    retarget: () => !retargetFails,
    needsMerge: () => {},
    green: () => true,
    queue: { read: () => [], take: () => {}, requeue: rows => { released.push(...rows.map(row => row.pr)); } },
    ledger: () => {},
  };

  expect(releaseStacks(deps)).toEqual({ released: [], waiting: [42986] });
  expect(pairs.map(pair => pair.child)).toEqual([42986, 42987]);
  closeFails = false;
  releaseStacks(deps);
  expect(pairs).toMatchObject([{ child: 42987, baseSuperseded: true }]);
  retargetFails = false;
  releaseStacks(deps);
  expect(released).toEqual([42987]);
  expect(pairs).toEqual([]);
});
