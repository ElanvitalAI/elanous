// LAND-CHECKS-REMOTE-BY-CAPACITY in the train graph — the check node's shard commands start on the placed host and fall back down
// the capacity ranking; isolation runs through the remote runner (never the HQ-local isolation-merge-check.sh).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finishShard, sh, ratchetRuns, repeatedUnmeasuredHosts, shardCommand, shardRanked, ratchetLowerLoadHosts, type LivePaths } from './live.js';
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
  test('ratchet invokes the product runner with placed and ranked candidates', () => {
    const [cmd, args, env] = shardCommand(paths, 'ratchet', '7', C, M, 'hostA', ranked, undefined, ranked());
    expect(cmd).toBe(process.execPath);
    expect(args[0]!.endsWith('src/land-graph/land-checks-remote.ts')).toBe(true);
    expect(args.slice(1)).toEqual(['ratchet', '7', C, M, '--repo', '/repo', '--worker', '/seat/OP/tools/enqueue-ratchet-remote.sh', '--hosts', 'hostA hostB hostC']);
    expect(env).toEqual({});
  });
  test('repeatedly unmeasured hosts are excluded from every shard fallback', () => {
    const excluded = new Set(['hostA']);
    expect(shardCommand(paths, 'ratchet', '7', C, M, 'hostB', ranked, excluded, ranked())[1].at(-1)).toBe('hostB hostC');
    expect(shardCommand(paths, 'tsc', '7', C, M, 'hostB', ranked, excluded)[2]).toEqual({ LAND_TSC_HOSTS: 'hostB hostC' });
    expect(shardCommand(paths, 'isolation', '7', C, M, 'hostB', ranked, excluded)[1].at(-1)).toBe('hostB hostC');
  });
  test('empty gates stay pinned and exclusions cannot remove the last gate', () => {
    expect(shardCommand(paths, 'ratchet', '7', C, M, '', () => [], undefined, [])[1].at(-1)).toBe('');
    expect(shardCommand(paths, 'ratchet', '7', C, M, 'hostA', () => [], new Set(['hostA']), ['hostA'])[1].at(-1)).toBe('hostA');
    expect(shardCommand(paths, 'isolation', '7', C, M, '', () => [])[1]).not.toContain('--hosts');
  });
});

describe('GATE-HOST-ALLOWLIST-FROM-FACTS — ranked fallback on the shard path', () => {
  const paths = { tools: '/seat/OP/tools', repo: '/repo' } as unknown as LivePaths;
  test('a placed non-gate host still carries the eligible ranked gate hosts, minus the excluded', () => {
    const ranked = shardRanked(undefined, () => ['gateA', 'nongate', 'gateB', 'ruledOut'], (h) => h !== 'ruledOut');
    expect(ranked).toEqual(['gateA', 'nongate', 'gateB']);
    const args = shardCommand(paths, 'ratchet', '7', 'c', 'm', 'nongate', () => ranked, new Set(['gateB']), ['gateA', 'gateB'])[1];
    expect(args.at(-2)).toBe('--hosts');
    expect(args.at(-1)).toBe('gateA');
  });
  test('the pre-tsc order wins when present; a failing ranking is empty, not a throw', () => {
    expect(shardRanked(['p1', 'p2'], () => ['x'], () => true)).toEqual(['p1', 'p2']);
    expect(shardRanked(undefined, () => { throw new Error('facts down'); }, () => true)).toEqual([]);
  });
});

test('ratchet ledger records each actual worker and its duration after fallback', () => {
  expect(ratchetRuns([
    'RATCHET_SKIP host=short reason=slots full',
    'RATCHET_HOST host=slow sec=81 result=unmeasured rc=2',
    'RATCHET_HOST host=free sec=42 result=passed rc=0',
  ].join('\n'))).toEqual([
    { host: 'slow', sec: 81, verdict: 'unmeasured', rc: 2 },
    { host: 'free', sec: 42, verdict: 'green', rc: 0 },
  ]);
});

test('train timeout during fallback records the running gate, excluding the skipped host', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-ledger-'));
  const ledgerFile = join(dir, 'attempts');
  try {
    const script = `
      import { dispatchRatchet, loadLandChecksPolicy } from ${JSON.stringify(join(import.meta.dir, '../land-checks-remote.ts'))};
      dispatchRatchet({ hosts: ['short', 'free'], head: 'abc', pr: '7' }, {
        createBundle: () => 'bundle', removeLocal() {}, now: Date.now, copy: () => true,
        probe: h => ({status: 0, stdout: '134217728 ' + (h === 'short' ? 1 : 134217728) + ' 0 0'}),
        ssh() { console.error('entered-ssh'); Bun.sleepSync(30000); }
      }, loadLandChecksPolicy());
    `;
    const r = await sh(process.execPath, ['-e', script], { timeoutMs: 2000 });
    expect(r.rc).toBe(124);
    expect(r.out).toContain('entered-ssh');
    const result = finishShard({ ...paths, ledgerFile }, 'ratchet', { host: 'short', spot: true }, 'short', [], false, 2000, 2, r);
    expect(JSON.parse(readFileSync(ledgerFile, 'utf8'))).toMatchObject({ host: 'free', verdict: 'unmeasured', rc: 124 });
    expect(result.verdict).toBe('unmeasured');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 15000);


test('ratchet timeout fallback requires fresh lower per-core load on an eligible different host', () => {
  const now = Date.parse('2026-12-23T00:00:00Z');
  const fact = (host: string, load1: number, ncpu = 32, age = 0) => ({ host, load1, ncpu, loadAt: new Date(now - age).toISOString() }) as never;
  const policy = { minFreeCores: 0, maxLoadPerCpu: 1, maxFactAgeMin: 5 };
  const facts = [fact('first', 20), fact('slow', 21), fact('equal', 20), fact('light', 3), fact('other', 7), fact('stale', 0, 32, 300001), fact('small', 8, 8)];
  expect(ratchetLowerLoadHosts('first', ['first','slow','equal','other','light','stale','small'], facts, policy, now)).toEqual(['light','other']);
  expect(ratchetLowerLoadHosts('missing', ['light'], facts, policy, now)).toEqual([]);
  expect(ratchetLowerLoadHosts('first', [], facts, policy, now)).toEqual([]);
  expect(ratchetLowerLoadHosts('first', ['first','equal','stale'], facts, policy, now)).toEqual([]);
});
