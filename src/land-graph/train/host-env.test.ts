import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readResourceLedger, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { missingDependencies, observeMissingDependency } from './host-env.js';
import { loadLandChecksPolicy } from '../land-checks-remote.js';
import { finishShard, repeatedUnmeasuredHosts, runShard, sh, type LivePaths } from './live.js';
import { parseLandTrainPolicy, type Car } from './plan.js';

const car: Car = { pr: 48434, head: 'a', files: ['src/car.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
const err = "TSC_ERR src/x.ts(1,2): error TS2307: Cannot find module 'node-pty' or its corresponding type declarations.";
const classify = (out = err, files = car.files, group = 'dependencies') =>
  missingDependencies('tsc', out + '\nTSC_PREFLIGHT result=failed new_errors=' + out.split('\n').length, [{ ...car, files }], () => JSON.stringify({ [group]: { 'node-pty': '*' } }));

test('exact membership in a merged dependency section, known unchanged diff only', () => {
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies', 'elanousOptionalIntegrations'])
    expect(classify(err, car.files, group)).toEqual(['node-pty']);
  for (const files of [['package.json'], ['bun.lock'], null]) expect(classify(err, files)).toEqual([]);
  for (const name of ['undeclared', 'node-pty/subpath', 'toString']) expect(classify(err.replace('node-pty', name))).toEqual([]);
  const complete = err + '\nTSC_PREFLIGHT result=failed new_errors=1';
  expect(missingDependencies('tsc', complete, [car, { ...car, files: ['package.json'] }], () => '{"dependencies":{"node-pty":"*"}}')).toEqual([]);
  expect(missingDependencies('tsc', complete, [car], () => '{')).toEqual([]);
});

test('mixed, incomplete and unrelated reds survive even beyond the signature sample', () => {
  for (const extra of ['TSC_ERR src/car.ts(1,1): error TS2322: wrong type', '(fail) test', 'TSC_PREFLIGHT result=failed new_errors=4'])
    expect(classify([err, err, err, extra].join('\n'))).toEqual([]);
  expect(classify('TSC_PREFLIGHT result=failed')).toEqual([]);
});

test('missing counts, unknown workers and truncated output cannot blame a host', async () => {
  const root = mkdtempSync('/tmp/train-env-');
  try {
    const paths = { repo: resolve(import.meta.dir, '../../..'), ledgerFile: join(root, 'train.jsonl'), stateRoot: root } as LivePaths;
    const footer = 'TSC_PREFLIGHT result=failed new_errors=1 host=actual';
    const clipped = await sh(process.execPath, ['-e', "console.log('x'.repeat(410000)); console.log(process.argv[1]); process.exitCode = 1", err + '\n' + footer], { timeoutMs: 10000 }); // 출처: #48465 sh truncation test bound
    expect(clipped.truncated).toBeTrue();
    expect(clipped.out).toContain(footer);
    for (const r of [clipped, ...[footer.replace(' new_errors=1', ''), footer.replace(' host=actual', ''), footer.replace('actual', '-')].map(line => ({ rc: 1, out: err + '\n' + line }))]) {
      const result = finishShard(paths, 'tsc', { host: 'placed', spot: true }, 'placed', [car], false, 10000, 1, r, 'HEAD');
      expect(result.verdict).toBe('red');
      expect(result.measuredHost).toBe(r.out.includes('host=actual') ? 'actual' : null);
    }
    const attempts = readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(attempts.map(a => a.host)).toEqual(['actual', 'actual', null, null]);
    expect(readResourceLedger(resourceLedgerPath(root))).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ratchet records actual fallback, excludes it from the cached gate order and throttles guardian across shards', async () => {
  const root = mkdtempSync('/tmp/train-env-');
  try {
    const repo = resolve(import.meta.dir, '../../..');
    const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo } as LivePaths;
    const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
    const resources = {
      ranked: ['a', 'b'], slots: loadLandChecksPolicy().slots ?? null,
      facts: ['a', 'b'].map(host => ({
        host, source: 'ledger' as const, health: 'healthy' as const, registryHealth: 'ready' as const,
        roles: ['gate' as const], preemptible: false, hq: false, paid: false, paidApproved: false,
        priority: 0, ncpu: 32, load1: 0, loadAt: new Date().toISOString(), memAvailGb: 64, note: null,
        readiness: { verdict: 'ready' as const, failed: [], at: new Date().toISOString() },
      })),
    };
    const run = (rc: number) => runShard(paths, policy, 'ratchet', { host: 'a', spot: false }, 'HEAD', 'main', [car], undefined, undefined, {
      gates: ['a', 'b'], resources, execute: async (_, args) => {
        if (!rc) expect(args.at(-1)).toBe('a');
        return { rc, out: rc ? ['RATCHET_HOST host=a sec=1 result=unmeasured rc=2', err, 'RATCHET_PREFLIGHT result=failed', 'RATCHET_HOST host=b sec=2 result=failed rc=1'].join('\n') : '' };
      },
    });
    expect(await run(1)).toMatchObject({ verdict: 'unmeasured', signature: 'ratchet:host-env:native-module', measuredHost: 'b' });
    expect((await run(0)).verdict).toBe('green');
    const ledger = resourceLedgerPath(root);
    observeMissingDependency(root, 'b', 'tsc');
    expect(readResourceLedger(ledger)).toMatchObject([{ host: 'b', signal: 'probe', ok: false }]);
    observeMissingDependency(root, 'b', 'tsc', Date.now() + 3_600_000);
    expect(readResourceLedger(ledger)).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('host/native-module exclusion expires after windowMin so a single gate or tsc host recovers on retry', async () => {
  const repo = resolve(import.meta.dir, '../../..');
  const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
  const windowMin = policy.check.hostUnmeasuredBench?.windowMin ?? policy.check.timeoutSec / 60;
  const t0 = Date.parse('2026-12-19T23:44:00Z');
  const row = JSON.stringify({
    at: new Date(t0).toISOString(), event: 'train.shard-attempt', shard: 'ratchet',
    host: 'a', verdict: 'unmeasured', reason: 'host/native-module',
    carsKey: JSON.stringify([[car.pr, car.head]]),
  });
  expect([...repeatedUnmeasuredHosts(row, 'ratchet', [car], true, t0 + windowMin * 60_000 - 1, windowMin)]).toEqual(['a']);
  expect([...repeatedUnmeasuredHosts(row, 'ratchet', [car], true, t0 + windowMin * 60_000, windowMin)]).toEqual([]);
  expect([...repeatedUnmeasuredHosts(row, 'ratchet', [car], true, t0 + 60_000, 0)]).toEqual([]);

  const root = mkdtempSync('/tmp/train-env-');
  try {
    const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo } as LivePaths;
    let clock = t0;
    const resources = {
      ranked: ['a'], slots: null,
      get facts() {
        return [{
          host: 'a', source: 'ledger' as const, health: 'healthy' as const, registryHealth: 'ready' as const,
          roles: ['gate' as const], preemptible: false, hq: false, paid: false, paidApproved: false,
          priority: 0, ncpu: 32, load1: 0, loadAt: new Date(clock).toISOString(), memAvailGb: 64, note: null,
          readiness: { verdict: 'ready' as const, failed: [], at: new Date(clock).toISOString() },
        }];
      },
    };
    let fixed = false;
    const run = () => runShard(paths, policy, 'tsc', { host: 'a', spot: false }, 'HEAD', 'main', [car], undefined, undefined, {
      resources, now: () => clock,
      execute: async () => fixed
        ? { rc: 0, out: 'TSC_PREFLIGHT result=passed host=a' }
        : { rc: 1, out: `${err}\nTSC_PREFLIGHT result=failed new_errors=1 host=a` },
    });
    expect((await run()).signature).toBe('tsc:host-env:native-module');
    clock += 60_000;
    fixed = true;
    expect((await run()).signature).toBe('tsc:no-eligible-host');
    clock += (policy.check.hostUnmeasuredBench?.windowMin ?? policy.check.timeoutSec / 60) * 60_000;
    expect((await run()).verdict).toBe('green');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
