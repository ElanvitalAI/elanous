import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import type { ShardResult } from '../../../land-graph/train/body.js';
import { loadLandChecksPolicy } from '../../../land-graph/land-checks-remote.js';
import { loadLandTrainPolicyFile, runShard, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type ShardKind } from '../../../land-graph/train/plan.js';

const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
const slots = loadLandChecksPolicy().slots!;
function gate(gb: number, index: number): HostFact {
  const readiness = { at: new Date().toISOString(), verdict: 'ready' as const, failed: [],
    passed: ['base', 'server_bun', 'gate_mirror', 'pty_spawn', 'data_disk', 'gate_role', 'gate_runtime', 'work_tree', 'eln_version'] };
  return { host: `fixture-${index}`, roles: ['gate'], preemptible: true, paid: false, paidApproved: true,
    hq: false, health: 'healthy', priority: index, ncpu: 32, load1: index, loadAt: new Date().toISOString(), memAvailGb: 64,
    readiness, capability: healMeasurements(readiness, null), note: null, source: 'ledger',
    guardian: { capacity: { memGb: gb } } };
}
const small = gate(16, 0), large = gate(64, 1);

function scene() {
  const root = mkdtempSync(join(tmpdir(), 'train-floor-'));
  const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
  const commands: string[] = [];
  return {
    [Symbol.dispose]() { rmSync(root, { recursive: true, force: true }); },
    commands,
    rows: () => readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
    expire() {
      const at = new Date(Date.now() - (policy.check.hostUnmeasuredBench!.windowMin + 1) * 60_000).toISOString();
      writeFileSync(paths.ledgerFile, this.rows().map(row => JSON.stringify({ ...row, at })).join('\n') + '\n');
    },
    run(kind: ShardKind, facts: HostFact[], out = '', floor: typeof slots | null = slots, rc = out ? 2 : 0) {
      const ranked = facts.map(f => f.host);
      const car = { pr: commands.length + 1, head: 'head', files: [], changedLines: 1, priorRefusals: 0, receipt: '' };
      return runShard(paths, policy, kind, { host: ranked[0]!, spot: true }, 'commit', 'main', [car], undefined, undefined, {
        // Keep the main verifier's reserved gate outside the train candidates under test.
        gates: ranked, resources: { facts: [gate(64, -1), ...facts], ranked, slots: floor },
        execute: async (_, args, opts) => {
          commands.push(kind === 'tsc' ? opts.env!.LAND_TSC_HOSTS! : args[args.indexOf('--hosts') + 1]!);
          return { rc, out };
        },
      });
    },
  };
}

test('C1/U1 · only capable hosts reach the live command, including fallback', async () => {
  using s = scene();
  await s.run('tsc', [small, large]);
  await s.run('isolation', [small]);
  await s.run('ratchet', [small], '', { ...slots, memGb: { ...slots.memGb, ratchet: slots.memGb.isolation } });
  expect(s.commands).toEqual([large.host, small.host, small.host]);
});

test('E3 · only short hosts produce a row without starting a worker', async () => {
  using s = scene();
  expect((await s.run('tsc', [small, gate(16, 2)])).signature).toBe('tsc:no-capable-host');
  expect(s.commands).toEqual([]);
  expect(s.rows().at(-1)).toMatchObject({ event: 'train.shard-no-capable-host', shard: 'tsc' });
});

test('E2 · unreadable floor retains the existing order and leaves evidence', async () => {
  using s = scene();
  await s.run('tsc', [small, large], '', null);
  expect(s.commands).toEqual([`${small.host} ${large.host}`]);
  expect(s.rows()[0].event).toBe('train.shard-floor-unreadable');
});

test('C2 · only measured resource refusals cool down, by kind, until the policy window expires', async () => {
  using s = scene();
  const other = gate(64, 2);
  await s.run('tsc', [large, other], `LAND_CHECK_TRIED ${large.host}:skipped:slots_full:0,${other.host}:skipped:probe_exit_255
TSC_PREFLIGHT result=unmeasured host= reason=no-free-slot`);
  await s.run('tsc', [large, other]);
  await s.run('isolation', [large]);
  expect((await s.run('tsc', [large])).signature).toBe('tsc:no-capable-host');
  expect(s.rows().some(r => r.host === large.host && r.untilMs > Date.now())).toBeTrue();
  s.expire();
  await s.run('tsc', [large], 'TSC_PREFLIGHT result=unmeasured reason=slots-unmeasured');
  await s.run('tsc', [large]);
  expect(s.commands).toEqual([`${large.host} ${other.host}`, other.host, large.host, large.host, large.host]);
});

test('C2 · a busy ratchet gate stays out of the explicit fallback list', async () => {
  using s = scene();
  const next = gate(64, 2);
  await s.run('ratchet', [large], `RATCHET_BUSY host=${large.host}
RATCHET_PREFLIGHT result=unmeasured reason=all-gate-hosts-unmeasured`);
  await s.run('ratchet', [next, large]);
  expect(s.commands).toEqual([large.host, next.host]);
});

test('C1 · available-only facts and host-specific reserves follow the remote slot policy', async () => {
  using s = scene();
  const available = { ...small, guardian: undefined, memAvailGb: 16 };
  await s.run('tsc', [available, large]);
  await s.run('tsc', [available, large], '', { ...slots, memReserveGateSpotGb: 16 - slots.memGb.tsc });
  expect(s.commands).toEqual([large.host, `${small.host} ${large.host}`]);
});

const third = gate(64, 2);
function trainScene(...results: ShardResult[]) {
  const pool = [small, large, third].map(({ host }) => ({ host, spot: true }));
  const requests: string[] = [];
  const rows: Record<string, unknown>[] = [];
  const check = createTrainCheck({
    now: Date.now,
    ledger: row => rows.push(row),
    check: async () => { throw new Error('Expected sharded check'); },
    shards: {
      pool: async () => pool,
      run: async (_, target) => {
        requests.push(target.host);
        const result = results.shift();
        if (!result) throw new Error('Unexpected shard attempt');
        return result;
      },
    },
  }, { ...policy, check: { ...policy.check, shards: ['tsc'], hostRedStreak: 2 } });
  return { requests, rows, run: (offset = 0) => check('commit', 'main', [], false, offset) };
}

test('M1 · retry past the actual unmeasured host after fallback', async () => {
  const s = trainScene(
    { verdict: 'unmeasured', measuredHost: large.host, detail: 'busy' },
    { verdict: 'green', detail: 'ok' },
  );
  const result = await s.run();
  expect(s.requests).toEqual([small.host, third.host]);
  expect(s.rows[1]).toMatchObject({ event: 'train.shard-rehost', from: large.host, to: third.host });
  expect(result).toMatchObject({ verdict: 'green', detail: `tsc@${third.host}=green` });
});

test('M2 · a redirected confirmation belongs to its measuring host in the ledger and next streak', async () => {
  const red = { verdict: 'red', detail: 'type error' } as const;
  const s = trainScene(red, red, { ...red, measuredHost: third.host }, red, { verdict: 'green', detail: 'ok' });
  await s.run();
  const confirmed = await s.run();
  expect(s.rows.at(-1)).toMatchObject({ event: 'train.shard-confirm', from: small.host, to: third.host, verdict: 'red' });
  expect(confirmed.detail).toContain(`tsc@${third.host}=red`);
  // The next red on the third host completes its streak and requires an independent check.
  expect((await s.run(2)).verdict).toBe('green');
  expect(s.requests).toEqual([small.host, small.host, large.host, third.host, large.host]);
});

test('r2 M1 · a successful fallback still cools the refused host until expiry', async () => {
  using s = scene();
  const facts = [large, third];
  await s.run('tsc', facts, `LAND_CHECK_TRIED ${large.host}:skipped:slots_full:0,${third.host}:passed
TSC_PREFLIGHT result=passed host=${third.host} secs=1`, slots, 0);
  await s.run('tsc', facts);
  s.expire();
  await s.run('tsc', facts);
  const both = `${large.host} ${third.host}`;
  expect(s.commands).toEqual([both, third.host, both]);
});

test('r2 M2 · a green confirmation routed back to the red worker cannot clear its streak', async () => {
  using s = scene();
  const red = { verdict: 'red', detail: 'type error' } as const;
  const confirmation = await s.run('tsc', [gate(32, 0), large],
    `TSC_PREFLIGHT result=passed main=main head=head host=${large.host} secs=1`, slots, 0);
  const train = trainScene(red, red, confirmation);
  await train.run(1);
  expect((await train.run(1)).verdict).toBe('unmeasured');
  expect(train.requests).toEqual([large.host, large.host, small.host]);
  expect(train.rows.at(-1)).toMatchObject({ event: 'train.shard-confirm', from: large.host, to: large.host, verdict: 'unmeasured' });
  expect(s.rows().at(-1).host).toBe(large.host);
});

test('r2 M2 · remote outcomes name the worker for every verdict', async () => {
  using s = scene();
  for (const kind of ['tsc', 'isolation', 'ratchet'] as const) {
    for (const [rc, status] of [[0, 'passed'], [1, 'failed'], [2, 'unmeasured']] as const) {
      const out = kind === 'ratchet' ? `RATCHET_HOST host=${third.host} sec=1 result=${status} rc=${rc}`
        : `${kind.toUpperCase()}_PREFLIGHT result=${status} host=${third.host} secs=1`;
      expect((await s.run(kind, [large, third], out, slots, rc)).measuredHost).toBe(third.host);
    }
  }
});

test('r2 M3 · the full check preserves the capacity hold without a retry', async () => {
  using s = scene();
  const train = trainScene(await s.run('tsc', [small]));
  expect(await train.run()).toMatchObject({
    verdict: 'unmeasured', detail: 'tsc: no capable host', signature: 'tsc:no-capable-host',
  });
  expect(train.requests).toEqual([small.host]);
  expect(s.commands).toEqual([]);
});
