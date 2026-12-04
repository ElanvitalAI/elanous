// LAND-CHECKS-REMOTE-BY-CAPACITY in the train graph — the check node's shard commands start on the placed host and fall back down
// the capacity ranking; isolation runs through the remote runner (never the HQ-local isolation-merge-check.sh).
import { describe, expect, test } from 'bun:test';
import { shardCommand, type LivePaths } from './live.js';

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
  test('no placement and no facts = the scripts pick their own hosts', () => {
    expect(shardCommand(paths, 'ratchet', '7', C, M, '', () => [])[2]).toEqual({});
    expect(shardCommand(paths, 'isolation', '7', C, M, '', () => [])[1]).not.toContain('--hosts');
  });
});
