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
