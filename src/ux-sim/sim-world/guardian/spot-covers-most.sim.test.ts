import { expect, test } from 'bun:test';
import { emptyFleet, guardSpot, loadFleet, loadSpotPolicy, nodeFacts, nodeHand, saveFleet, type SpotFacts, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { batchOut } from '../fleet/spot-implement-role.js';
import { runRemoteCheck, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { loadReviewPlacementPolicy, withRelayHosts } from '../../../agent-substrate/review-placement.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as fixedReviewScenes } from '../supervisors/goal-guardian-ondemand-justify-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the real daily review proposes draining unjustified fixed VMs and keeps justified ones', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-daily-review-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await fixedReviewScenes[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);

test('daily guardian review records work rows from real event files once per day', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-workday-'));
  try {
    const conductor = join(universeRoot, 'loop-agents', 'fleet-conductor');
    const train = join(universeRoot, 'land-graph');
    mkdirSync(conductor, { recursive: true });
    mkdirSync(train, { recursive: true });
    const ts = '2026-12-11T14:00:00.000Z';
    writeFileSync(join(conductor, 'events.jsonl'), [
      { ts, kind: 'placed', host: 'spot-worker' },
      { ts, kind: 'placed', host: 'compute-missing', spotCapable: true },
      { ts, kind: 'placed', host: 'local-worker', spotCapable: true },
      { ts, kind: 'pregate-done', host: 'spot-worker' },
      { ts: '2026-12-10T14:00:00.000Z', kind: 'placed', host: 'spot-worker' },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    writeFileSync(join(train, 'train.jsonl'), JSON.stringify({ at: ts, event: 'train.shard', host: 'spot-worker' }) + '\n');
    recordWorldEvents([{ event: 'world-actor', at: ts, by: 'test', actor: {
      id: 'host:local-worker', host: 'local-worker', kind: 'host', mode: 'owner', registered: true, meta: { paid: false },
    } }], resourceLedgerPath(universeRoot));
    await fixedReviewScenes[0]!.run({ universeRoot, recorder: { event() {} } } as never);
    const rows = readResourceLedger(resourceLedgerPath(universeRoot)).filter(e => e.event === 'world-spot-work-review');
    expect(rows).toHaveLength(12);
    const first = rows.filter(row => row.day === '2026-12-12');
    expect(first.map(row => row.workKind).sort()).toEqual(['impl', 'maint', 'pregate', 'relay', 'review', 'shard']);
    expect(first.find(row => row.workKind === 'impl')).toMatchObject({ counts: { spot: 1, fixed: 1, local: 1, unknown: 0 }, spotCapablePercent: 100,
      fixedOnly: [{ workKind: 'landing', reason: 'Measured restart recovery exceeded the landing deadline in three interruptions', reviewDate: '2026-12-13' }] });
    expect(first.find(row => row.workKind === 'pregate')?.counts).toEqual({ spot: 1, fixed: 0, local: 0, unknown: 0 });
    expect(first.find(row => row.workKind === 'shard')?.counts).toEqual({ spot: 1, fixed: 0, local: 0, unknown: 0 });
    expect(first.find(row => row.workKind === 'review')?.counts).toBeNull();
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('ready relay spot receives review role only after relay verification', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spot-review-role-'));
  try {
    for (const ready of [true, false]) {
      const answer = async () => ({ ok: ready, detail: ready ? 'ready' : 'offline' });
      const world = spotWorld(join(universeRoot, String(ready)), {
        lease: async () => ({ ok: true, detail: 'leased' }),
        readBatch: () => batchOut([{ id: 'proof', state: 'done', summary: 'CHILD_RESULT proof pr=123 head=aaaaaaaaaaaa' }]),
        relay: { hqUrl: () => ({ url: 'http://relay.invalid', why: 'test' }), writeUrl: answer, renew: answer, status: answer, notice: answer },
      });
      const deps = world.deps();
      const offer = deps.policy.offers.find(o => o.market === 'spot')!;
      const worker: SpotWorker = { host: 'spot-test', offerId: offer.id, provider: offer.provider, market: 'spot', region: offer.region,
        zone: offer.zone, type: offer.type, instanceId: 'i-test', publicIp: null, tailnetIp: null, hourlyUsd: 0.2,
        state: 'ready', launchedAt: deps.now.toISOString(), stateAt: deps.now.toISOString(), ramGiB: 64 };
      saveFleet(deps, { ...emptyFleet(), workers: [worker] });
      const result = await nodeHand(deps, 'hand-proof', 'spot-test', 'batch');
      expect(result.outcome).toBe(ready ? 'ok' : 'held');
      if (ready) {
        expect(world.registry['spot-test']?.roles).toContain('review');
        const fleet = loadFleet(deps.root);
        fleet.workers[0]!.roles = ['gate', 'test', 'hand'];
        saveFleet(deps, fleet);
        delete world.registry['spot-test'];
        deps.conductorDir = join(universeRoot, 'conductor');
        deps.policy = { ...deps.policy, demand: { ...deps.policy.demand,
          stages: deps.policy.demand.stages.map(stage => stage.stage === 'impl' ? { ...stage, on: false } : stage) } };
        await nodeFacts(deps);
        expect(world.registry['spot-test']?.roles).toContain('review');
      } else expect(world.registry['spot-test']?.roles ?? []).not.toContain('review');
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('the train check rehosts an explicitly preempted shard during the same check', async () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const events: Array<Record<string, unknown>> = [];
  const calls: string[] = [];
  const check = createTrainCheck({
    check: async () => ({ verdict: 'unmeasured', detail: 'unexpected combined check' }),
    now: () => 1000, ledger: row => { events.push(row); },
    shards: {
      pool: async () => [{ host: 'spot-a', spot: true }, { host: 'local-a', spot: false }],
      run: async (_kind, host) => {
        calls.push(host.host);
        return host.host === 'spot-a' ? { verdict: 'preempted', detail: 'spot interrupted' } : { verdict: 'green', detail: 'measured' };
      },
    },
  }, { ...policy, check: { ...policy.check, shards: ['tsc'] } });
  const result = await check('c'.repeat(40), 'd'.repeat(40), [], false);
  expect(result.verdict).toBe('green');
  expect(calls).toEqual(['spot-a', 'local-a']);
  expect(events.find(row => row.event === 'train.shard-rehost')).toMatchObject({ from: 'spot-a', to: 'local-a' });
});

test('a preempted shard moves to another spot in the same check; no surviving host stays unmeasured', async () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const checkWith = (survivor: boolean, calls: string[]) => createTrainCheck({
    check: async () => ({ verdict: 'unmeasured', detail: 'unexpected combined check' }),
    now: () => 1000, ledger: () => {},
    shards: {
      pool: async () => [{ host: 'spot-a', spot: true }, ...(survivor ? [{ host: 'spot-b', spot: true }] : [])],
      run: async (_kind, host) => {
        calls.push(host.host);
        return host.host === 'spot-a' ? { verdict: 'preempted', detail: 'spot interrupted' } : { verdict: 'green', detail: 'measured' };
      },
    },
  }, { ...policy, check: { ...policy.check, shards: ['tsc'] } });
  const calls: string[] = [];
  expect((await checkWith(true, calls)('c'.repeat(40), 'd'.repeat(40), [], false)).verdict).toBe('green');
  expect(calls).toEqual(['spot-a', 'spot-b']);
  const noHosts: string[] = [];
  expect((await checkWith(false, noHosts)('c'.repeat(40), 'd'.repeat(40), [], false)).verdict).toBe('unmeasured');
  expect(noHosts).toEqual(['spot-a']);
});

test('synthetic day rehosts interrupted shards without leaving 15 percent unmeasured', async () => {
  const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
  const start = Date.parse('2026-12-12T00:00:00Z');
  let tick = 0;
  let rehosts = 0;
  const rehostTicks: number[] = [];
  const check = createTrainCheck({
    check: async () => ({ verdict: 'unmeasured', detail: 'unexpected combined check' }),
    now: () => start + tick * 86_400_000 / 1002,
    ledger: row => { if (row.event === 'train.shard-rehost') { rehosts++; rehostTicks.push(tick); } },
    shards: {
      pool: async () => [{ host: 'spot-a', spot: true }, { host: 'local-a', spot: false }],
      run: async (_kind, host) => host.host === 'spot-a' && tick < 385
        ? { verdict: 'preempted', detail: 'spot interrupted' }
        : { verdict: 'green', detail: 'measured' },
    },
  }, { ...policy, check: { ...policy.check, shards: ['tsc'] } });
  let unmeasured = 0;
  for (tick = 0; tick < 1002; tick++) {
    const result = await check(tick.toString(16).padStart(40, '0'), 'd'.repeat(40), [], false);
    if (result.verdict === 'unmeasured') unmeasured++;
    if (tick < 385) expect(rehostTicks[tick]).toBe(tick);
  }
  expect(rehosts).toBe(385);
  // Source: #57092 — the synthetic day has 1002 measured ticks and a 15% ceiling.
  expect(unmeasured / 1002).toBeLessThan(0.15);
});

test('land shard retries a lost spot immediately and an empty fleet stays unmeasured', () => {
  const hosts: string[] = [];
  const io: RemoteIo = {
    createBundle: () => '/synthetic/bundle', copy: () => true, removeLocal: () => {}, now: () => 0,
    ssh: host => { hosts.push(host); return host === 'spot-a'
      ? { status: 255, stdout: '', stderr: 'preempted' }
      : { status: 0, stdout: 'ISOLATION_PREFLIGHT result=passed', stderr: '' }; },
  };
  const policy = { sshConnectTimeoutSec: 10, copyTimeoutSec: 60, timeoutSec: { tsc: 900, isolation: 900 } };
  const input = { pr: '123', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: '/synthetic', hosts: ['spot-a', 'local-a'] };
  const result = runRemoteCheck('isolation', input, io, policy);
  expect([result.status, result.host, hosts]).toEqual(['passed', 'local-a', ['spot-a', 'local-a']]);
  expect(result.tried).toEqual([{ host: 'spot-a', status: 'unmeasured', why: 'ssh-255' }, { host: 'local-a', status: 'passed' }]);
  const empty = runRemoteCheck('isolation', { ...input, hosts: [] }, io, policy);
  expect([empty.status, empty.rc, empty.line]).toEqual(['unmeasured', 2, 'ISOLATION_PREFLIGHT result=unmeasured reason=no-hosts']);
});

test('relay review capacity defaults to two while an explicit stop stays stopped', () => {
  const relay = loadReviewPlacementPolicy().relay!;
  // Source: #57092 — relay review capacity is the reviewed policy default.
  expect(relay.cap).toBeGreaterThanOrEqual(2);
  const spot = { host: 'spot-test', preemptible: true, cap: null, load1: 0, ncpu: 8 };
  // Source: #57092 — an unconfigured spot inherits the reviewed relay capacity.
  expect(withRelayHosts([], [spot], relay.cap)[0]?.cap).toBeGreaterThanOrEqual(2);
  // Source: #57092 — an explicit zero capacity remains an intentional stop.
  expect(withRelayHosts([{ ...spot, cap: 0 }], [spot], relay.cap)[0]?.cap).toBe(0);
});

test('idle spots cover only their share of a sustained shortfall', () => {
  const now = new Date('2026-12-13T08:17:00Z');
  const policy = loadSpotPolicy();
  const worker = (host: string): SpotWorker => ({
    host, offerId: 'offer', provider: 'aws', market: 'spot', region: 'r', zone: 'z', type: 'r8g.2xlarge',
    instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.213, state: 'ready',
    launchedAt: '2026-12-13T07:00:00Z', stateAt: '2026-12-13T07:00:00Z',
    lastBusyAt: new Date(+now - policy.fleet.idleMin * 60_000).toISOString(),
    lastDeskObservationAt: new Date(+now - Math.min(policy.fleet.idleMin, policy.launchWhen.maxFactAgeMin) * 60_000).toISOString(),
  });
  const facts: SpotFacts = {
    at: now.toISOString(), autoscale: { at: now.toISOString(), pressureOn: true, sustained: true, why: 'test pressure', onDemandStartAllowed: false },
    monthSpendUsd: 0, load: { 'spot-a': 0.02, 'spot-b': 0.02 }, leases: [], desk: {},
    demand: { extra: 3, why: 'waiting work' }, runRateUsd: 0, hoursLeft: 400,
  };
  const decide = (extra: number) => guardSpot({ ...emptyFleet(), workers: [worker('spot-a'), worker('spot-b')] },
    { ...facts, demand: { extra, why: 'waiting work' } }, policy, now).find(c => c.action === 'launch');
  expect(decide(5)?.allowed).toBe(true);
  expect(decide(4)?.allowed).toBe(false);
  expect(decide(4)?.deny).toContain('no add above the floor');
});
