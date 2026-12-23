import { expect, test } from 'bun:test';
import { createTrainCheck } from './check.js';
import type { LandTrainPolicy } from './plan.js';

test('a train without shard ports delegates to the combined check', async () => {
  const runTrainCheck = createTrainCheck({
    async check(commit, main, cars, options) {
      expect({ commit, main, cars, options }).toEqual({
        commit: 'candidate', main: 'base', cars: [], options: { isolation: false },
      });
      return { verdict: 'green', detail: 'combined check passed' };
    },
    now: () => 0,
    ledger: () => {},
  }, { check: { shards: [], avoidHosts: [] } } as unknown as LandTrainPolicy);
  const result = await runTrainCheck('candidate', 'base', [], false);
  expect(result).toEqual({ verdict: 'green', detail: 'combined check passed' });
});

test('red shard retains the measured host for attribution', async () => {
  const runTrainCheck = createTrainCheck({
    check: async () => ({ verdict: 'green', detail: '' }),
    shards: {
      pool: async () => [{ host: 'assigned', spot: false }],
      run: async () => ({ verdict: 'red', detail: 'failed', signature: 'failure', measuredHost: 'actual' }),
    },
    now: () => 0,
    ledger: () => {},
  }, { check: { shards: ['tsc'], avoidHosts: [], infraRed: [] } } as unknown as LandTrainPolicy);
  const result = await runTrainCheck('candidate', 'base', [], false);
  expect(result.verdict).toBe('red');
  expect(result.redHosts).toEqual({ tsc: 'actual' });
});

// FU-RECOVERY-B1676FA4DB22B685901D-86: tsc for car 49250 went red on one spot host and green on two others («Host environment suspected»)
const car49250 = { pr: 49250, head: '0769841387cf3aa710623f7b6bc1bbc5fe6807c8', receipt: 'pregate-49250' } as never;
function dissentCheck(verdicts: Record<string, 'red' | 'green'>, failed: string[][], ledger: Record<string, unknown>[], history: Record<string, unknown>[] = []) {
  return createTrainCheck({
    check: async () => ({ verdict: 'green', detail: '' }),
    shards: {
      pool: async () => [{ host: 'spot-aws-12211826-e8413691', spot: true }, { host: 'msb1', spot: false }, { host: 'spot-aws-12211826-f1d3c86a', spot: true }],
      run: async (_kind, target) => verdicts[target.host] === 'red'
        ? { verdict: 'red', detail: 'tsc failed', signature: 'tsc:TS2307' }
        : { verdict: 'green', detail: 'tsc passed' },
      health: { blocked: () => new Set<string>(), fail: (host: string, shard: string, detail: string) => { failed.push([host, shard, detail]); } } as never,
    },
    now: () => 0,
    history: () => history as never,
    ledger: (row) => { ledger.push(row as Record<string, unknown>); },
  }, { check: { shards: ['tsc'], avoidHosts: [], infraRed: [], hostRedStreak: 2 } } as unknown as LandTrainPolicy);
}

test('a car red that the re-check on other hosts measures green counts once against the red host', async () => {
  const failed: string[][] = [], ledger: Record<string, unknown>[] = [];
  const verdicts = { 'spot-aws-12211826-e8413691': 'red', 'msb1': 'green', 'spot-aws-12211826-f1d3c86a': 'green' } as const;
  const check = dissentCheck(verdicts, failed, ledger);
  expect((await check('rebuild-1', 'main', [car49250], false)).verdict).toBe('red');
  expect(failed).toEqual([]);
  expect((await check('rebuild-2', 'main', [car49250], false, 1)).verdict).toBe('green');
  expect((await check('rebuild-3', 'main', [car49250], false, 2)).verdict).toBe('green');
  expect(failed).toEqual([['spot-aws-12211826-e8413691', 'tsc', 'red disproved by green on msb1']]);
  expect(ledger.filter(r => r.event === 'train.shard-red-disproved').map(r => [r.host, r.green])).toEqual([['spot-aws-12211826-e8413691', 'msb1']]);
});

test('restart restores red inputs and remembers a disproved red', async () => {
  const failed: string[][] = [], ledger: Record<string, unknown>[] = [];
  const verdicts = { 'spot-aws-12211826-e8413691': 'red', 'msb1': 'green', 'spot-aws-12211826-f1d3c86a': 'green' } as const;
  await dissentCheck(verdicts, failed, ledger)('rebuild-1', 'main', [car49250], false);
  await dissentCheck(verdicts, failed, ledger, [...ledger])('rebuild-2', 'main', [car49250], false, 1);
  await dissentCheck(verdicts, failed, ledger, [...ledger])('rebuild-3', 'main', [car49250], false, 2);
  expect(failed).toEqual([['spot-aws-12211826-e8413691', 'tsc', 'red disproved by green on msb1']]);
  expect(ledger.filter(r => r.event === 'train.shard-red-disproved')).toHaveLength(1);
});

test('a changed main does not attribute a rebuilt green to the red host', async () => {
  const failed: string[][] = [], ledger: Record<string, unknown>[] = [];
  const verdicts = { 'spot-aws-12211826-e8413691': 'red', 'msb1': 'green' } as const;
  await dissentCheck(verdicts, failed, ledger)('rebuild-1', 'old-main', [car49250], false);
  await dissentCheck(verdicts, failed, ledger, [...ledger])('rebuild-2', 'fixed-main', [car49250], false, 1);
  expect(failed).toEqual([]);
  expect(ledger.filter(r => r.event === 'train.shard-red-disproved')).toEqual([]);
});

test('a red every host agrees on blames no host', async () => {
  const failed: string[][] = [], ledger: Record<string, unknown>[] = [];
  const verdicts = { 'spot-aws-12211826-e8413691': 'red', 'msb1': 'red', 'spot-aws-12211826-f1d3c86a': 'red' } as const;
  const check = dissentCheck(verdicts, failed, ledger);
  expect((await check('rebuild-1', 'main', [car49250], false)).verdict).toBe('red');
  expect((await check('rebuild-2', 'main', [car49250], false, 1)).verdict).toBe('red');
  expect(failed).toEqual([]);
});

test('gates shard skips shardCarry lookup and record while tsc uses them', async () => {
  const calls: string[] = [];
  const check = createTrainCheck({
    check: async () => ({ verdict: 'green', detail: '' }),
    shards: {
      pool: async () => [{ host: 'h1', spot: false }],
      run: async () => ({ verdict: 'green', detail: 'ok' }),
    },
    shardCarry: {
      lookup: (kind) => { calls.push(`lookup:${kind}`); return null; },
      record: (kind) => { calls.push(`record:${kind}`); },
    },
    now: () => 0,
    ledger: () => {},
  }, { check: { shards: ['gates', 'tsc'], avoidHosts: [], infraRed: [] } } as unknown as LandTrainPolicy);
  expect((await check('c1', 'm1', [car49250], false)).verdict).toBe('green');
  expect(calls).toEqual(['lookup:tsc', 'record:tsc']);
});
