// LAND-CHECKS-REMOTE-BY-CAPACITY in the train graph — the check node's shard commands start on the placed host and fall back down
// the capacity ranking; isolation runs through the remote runner (never the HQ-local isolation-merge-check.sh).
import { describe, expect, test } from 'bun:test';
import { repeatedUnmeasuredHosts, shardCommand, type LivePaths } from './live.js';
import type { Car } from './plan.js';

test('repeated unmeasured excludes only the same shard and PR heads; green resets it', () => {
  const cars: Car[] = [{ pr: 7, head: 'abc', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }];
  const row = (verdict: string, host = 'spot') => JSON.stringify({ event: 'train.shard-attempt', shard: 'ratchet', host, carsKey: JSON.stringify([[7, 'abc']]), verdict });
  expect([...repeatedUnmeasuredHosts([row('unmeasured'), row('unmeasured')].join('\n'), 'ratchet', cars)]).toEqual(['spot']);
  expect([...repeatedUnmeasuredHosts([row('unmeasured'), row('green'), row('unmeasured')].join('\n'), 'ratchet', cars)]).toEqual([]);
  expect([...repeatedUnmeasuredHosts([row('unmeasured'), row('unmeasured')].join('\n'), 'tsc', cars)]).toEqual([]);
  expect([...repeatedUnmeasuredHosts([row('unmeasured'), row('unmeasured')].join('\n'), 'ratchet', [{ ...cars[0]!, head: 'new' }])]).toEqual([]);
});

const paths = { tools: '/seat/OP/tools', repo: '/repo' } as LivePaths;
const ranked = () => ['hostA', 'hostB', 'hostC'];
const C = 'c'.repeat(40), M = 'm'.repeat(40);

describe('shardCommand', () => {
  test('isolation = remote runner with the placed host first, then the ranking', () => {
    const [cmd, args] = shardCommand(paths, 'isolation', '7', C, M, 'hostB', ranked);
    expect(cmd).toBe(process.execPath);
    expect(args[0]!.endsWith('src/land-graph/land-checks-remote.ts')).toBe(true);
    expect(args.slice(1)).toEqual(['isolation', '7', C, M, '--repo', '/repo', '--hosts', 'hostB hostA hostC']);
    expect(args.join(' ')).not.toContain('isolation-merge-check.sh');
  });
  test('tsc = preflight with LAND_TSC_HOSTS in placed-then-ranked order', () => {
    const [, args, env] = shardCommand(paths, 'tsc', '7', C, M, 'hostC', ranked);
    expect(args[0]).toBe('/seat/OP/tools/enqueue-tsc-preflight.sh');
    expect(env).toEqual({ LAND_TSC_HOSTS: 'hostC hostA hostB' });
  });
  test('ratchet = placed host ⊕ next ranked host as fallback', () => {
    const [, args, env] = shardCommand(paths, 'ratchet', '7', C, M, 'hostA', ranked);
    expect(args[0]).toBe('/seat/OP/tools/enqueue-ratchet-preflight.sh');
    expect(env).toEqual({ LAND_RATCHET_HOST: 'hostA', LAND_RATCHET_FALLBACK: 'hostB' });
  });
  test('repeatedly unmeasured hosts are excluded from every shard fallback', () => {
    const excluded = new Set(['hostA']);
    expect(shardCommand(paths, 'ratchet', '7', C, M, 'hostB', ranked, excluded)[2]).toEqual({ LAND_RATCHET_HOST: 'hostB', LAND_RATCHET_FALLBACK: 'hostC' });
    expect(shardCommand(paths, 'tsc', '7', C, M, 'hostB', ranked, excluded)[2]).toEqual({ LAND_TSC_HOSTS: 'hostB hostC' });
    expect(shardCommand(paths, 'isolation', '7', C, M, 'hostB', ranked, excluded)[1].at(-1)).toBe('hostB hostC');
  });
  test('no placement and no facts = the scripts pick their own hosts', () => {
    expect(shardCommand(paths, 'ratchet', '7', C, M, '', () => [])[2]).toEqual({});
    expect(shardCommand(paths, 'isolation', '7', C, M, '', () => [])[1]).not.toContain('--hosts');
  });
});
