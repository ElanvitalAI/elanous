import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandTrain, type CheckResult, type TrainPorts } from '../../../land-graph/train/body.js';
import { infraRedOf, parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { Repair } from '../../../land-graph/train/regate-repair.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
policy.check.unmeasuredLands = false; // an outage parks the bundle only when a missing result holds (UNMEASURED-DOES-NOT-HOLD switched off)
const prs = [48960, 48954, 48957, 48962, 48971, 49049, 49044];
const bad = prs[3]!;
const good = prs.filter(pr => pr !== bad);
const sha = (n: number) => n.toString(16).padStart(40, '0');
const ids = (cars: readonly Car[]) => cars.map(c => c.pr);

async function ride(scene: 'owner' | 'split' | 'infra' | 'outage' | 'tip' | 'receipt' | 'shard' | 'busy' | 'two') {
  const root = mkdtempSync(join(tmpdir(), 'partial-train-'));
  const events: Record<string, unknown>[] = [];
  const ledger = (row: Record<string, unknown>) => { events.push(row); };
  const repairs: Repair[] = [];
  const attempts: { commit: string; host: string; cars: number[] }[] = [];
  const departed: number[] = [];
  const hosts = prs.slice(0, 3).map(n => 'sim-' + n);
  let lines: QueueLine[] = prs.map(pr => ({ pr, note: '' }));
  let tip = sha(0);
  const green: CheckResult = { verdict: 'green', detail: 'passed' };
  function check(commit: string, cars: readonly Car[], host: string): CheckResult {
    if (!cars.length) return green;
    attempts.push({ commit, host, cars: ids(cars) });
    if (scene === 'infra' || scene === 'outage' || scene === 'shard') {
      if (scene !== 'outage' && host !== attempts[0]!.host) return { ...green, measuredHost: host };
      return { verdict: 'red', measuredHost: host, detail: 'preflight died at src/preview/terminal.ts:147' };
    }
    if (attempts.length === 1 && (scene === 'tip' || scene === 'receipt')) {
      if (scene === 'tip') tip = sha(1);
      return green;
    }
    const culprit = ids(cars).find(pr => pr === bad || (scene === 'two' && pr === prs[5]));
    if (!culprit) return green;
    const detail = scene === 'split' ? 'focused failed' : 'TSC_ERR src/example/' + culprit + '.ts(9,2): error TS2322';
    return { verdict: 'red', detail, signature: detail };
  }
  const ports: TrainPorts = {
    ledger, now: Date.now, main: async () => tip,
    build: async (main, cars) => ({ commit: main + cars.map(c => c.head).join(''), merged: [...cars], conflicts: [] }),
    check: async () => green,
    async land(car, receipt) {
      if (scene === 'tip') tip += car.head;
      return { landed: receipt.prs[car.pr] === car.head, detail: 'receipt checked' };
    },
    verifyReceipt: async car => ({ reviewRequired: false, head: scene === 'receipt' && attempts.length && car.pr === bad ? sha(2) : car.head }),
    ...(scene === 'shard' ? { shards: {
      pool: async () => hosts.map(host => ({ host, spot: false })),
      run: async (kind, host, commit, _main, cars) => kind === 'tsc' ? check(commit, cars, host.host) : green,
    } } : { fast: {
      cut: () => false, post: async () => ({}),
      check: async (commit, _main, cars, _signal, excluded) => check(commit, cars, hosts.find(h => !excluded?.has(h))!),
    } }),
  };
  try {
    const result = await serveQueue({
      queue: { read: () => lines, take: taken => { lines = lines.filter(l => !taken.includes(l.pr)); },
        requeue: back => { lines.unshift(...back); } },
      resolve: async ns => ({ cars: ns.map(pr => ({ pr, head: sha(pr), files: ['src/example/' + pr + '.ts'],
        changedLines: 1, priorRefusals: 0, receipt: 'GREEN' })), skipped: [] }),
      runTrain: (cars, hooks) => runLandTrain(cars, ports, hooks?.pickPolicy ?? policy, { ...hooks, root }),
      dropForRepair: repair => { repairs.push(repair); return scene !== 'busy'; },
      greenDeparture: pr => { departed.push(pr); },
      ledger, wait: async () => new Promise<void>(resolve => setImmediate(resolve)), stop: () => true,
    }, policy);
    return { result, attempts, repairs, events, departed, lines };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

for (const scene of ['owner', 'split', 'tip', 'receipt'] as const) test('one culprit, same cycle: ' + scene, async () => {
  const { result, repairs, attempts, events } = await ride(scene);
  expect(attempts[0]?.cars).toEqual(prs);
  expect(result.trains).toBe(1);
  expect([...result.landed].sort()).toEqual([...good].sort());
  expect(result.requeued).toEqual([]);
  expect(repairs.map(r => [r.pr, r.head])).toEqual([[bad, sha(scene === 'receipt' ? 2 : bad)]]);
  expect(events.find(e => e.event === 'train.isolate')?.how).toBe(scene === 'split' ? 'halve' : 'owner');
  if (scene === 'owner') expect(attempts[1]?.cars).toEqual(good);
});

for (const scene of ['infra', 'shard', 'outage'] as const) test('one independent infrastructure retry: ' + scene, async () => {
  const { result, attempts, repairs, events, departed } = await ride(scene);
  expect(attempts.map(a => a.cars)).toEqual([prs, prs]);
  expect(attempts[1]!.host).not.toBe(attempts[0]!.host);
  expect(attempts[1]!.commit).toBe(attempts[0]!.commit);
  expect(events.filter(e => e.event === 'train.infra_retry')).toHaveLength(1);
  expect(result.landed).toEqual(scene === 'outage' ? [] : prs);
  expect(result.parked).toEqual(scene === 'outage' ? prs : []);
  expect([result.requeued, result.culprits, repairs, departed]).toEqual([[], [], [], []]);
});

test('two independent failures isolate recursively', async () => {
  const { result, repairs } = await ride('two');
  expect(result.landed).toEqual(good.filter(pr => pr !== prs[5]));
  expect(repairs.map(r => r.pr).sort()).toEqual([bad, prs[5]!].sort());
  expect(result.requeued).toEqual([]);
});

test('busy repair handoff preserves only the failed head', async () => {
  const { result, lines } = await ride('busy');
  expect(result.landed).toEqual(good);
  expect(lines).toEqual([{ pr: bad, note: expect.stringContaining('parked: repair-lane head=' + sha(bad)) }]);
});

test('host failures and code diagnostics stay distinct', () => {
  for (const detail of ['node-pty', 'native module unavailable', 'push rc=128', 'rc=124', 'timeout', 'ENOSPC', 'disk full'])
    expect(infraRedOf(detail, policy)).toBeTruthy();
  expect(infraRedOf('TSC_ERR src/timeout.ts(1,2): error TS2322', policy)).toBeNull();
});
