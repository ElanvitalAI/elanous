import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { decideReviewPlacement } from '../../../agent-substrate/review-placement.js';
import { ensurePrLandHeavyRemote } from '../../../cli/pr-land-heavy-remote.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { acquireSlot, type SlotEntry, type SlotPorts } from '../../../kit/tsc-radius/index.js';
import { loadTscRadiusPolicy, slotMemory } from '../../../kit/tsc-radius/live.js';
import { livePaths, loadLandTrainPolicyFile, runShard } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { recordWorldEvents, recordSlotCapacityPolicy, requestSlotLease } from '../../../resource-ledger/resource-ledger.js';
import { GATE_REMOTE_DEFAULTS } from '../../../self-implement/gate-remote.js';

test('guardian world events drive all four live doors, queue and lease recovery', async () => {
  const root = mkdtempSync('/tmp/gate-placement-');
  const ledger = join(root, 'world.jsonl');
  const env = { RESOURCE_FACTS_LEDGER: ledger, RESOURCE_FACTS_POLICY: join(root, 'absent'), ELANOUS_STATE_DIR: root };
  const saved = Object.entries(env).map(([k]) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  const now = Date.now();
  const names = ['hot', 'idle', 'warm'];
  const head = 'a'.repeat(40), main = 'b'.repeat(40);
  const rows = () => readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).filter(r => r.ev === 'placement');
  function seed(loads: number[], stale = false, idleGb = 123, everyGb?: number) {
    names.forEach((host, i) => recordWorldEvents([{ event: 'world-actor', at: new Date(now).toISOString(), by: 'loop:guardian',
      actor: { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, owner: 'RES',
        meta: { roles: ['gate', 'review'], health: 'healthy', registryHealth: 'ready', ncpu: 32, load1: loads[i]! * 32,
          memAvailGb: everyGb ?? (i === 0 ? 189 : i === 1 ? idleGb : 123), factsAt: new Date(stale && i === 1 ? 0 : now).toISOString() } } }], ledger));
    resetResourceFactsCache();
  }
  const review = () => decideReviewPlacement({ localHost: 'caller', localCap: 0, hostsTriedMax: 3, env: {},
    hosts: names.map(host => ({ host, cap: names.length, load1: 0, ncpu: 32 })) });
  try {
    seed([2, 0.1, 1.2]);
    submit(liveDeskStore(root), loadJobKinds(), { kind: 'pregate-light', by: 'OP', params: { pr: '42', head } }, now);
    const desk = liveDispatch(root, now, { room: () => names.map((host, i) => ({ host, free: i ? 1 : 8 })), launch: () => 1 });
    expect(desk.launched.map(j => j.host)).toEqual(['idle']);
    const tried: string[] = [];
    ensurePrLandHeavyRemote({ pr: 42, head, main, repo: root, evidenceDir: root }, {
      settings: { ...GATE_REMOTE_DEFAULTS, host: 'hot', slotWaitSeconds: 0 },
      runRemote: opts => { tried.push(opts.host); return { kind: 'busy' }; }, observe() {},
    });
    expect(tried).toEqual(['idle']);
    const orders: (string | undefined)[] = [];
    await runShard({ ...livePaths(), ledgerFile: join(root, 'train') }, parseLandTrainPolicy(loadLandTrainPolicyFile()),
      'tsc', { host: 'hot', spot: false }, head, main, [], undefined, undefined, {
        execute: async (_, __, opts) => { orders.push(opts.env?.LAND_TSC_HOSTS); return { rc: 0, out: '' }; },
      });
    expect(orders).toEqual(['idle']);
    // REVIEW-ROOM-BY-CAP: a review waits for a model, so a CPU-busy host stays a candidate (least loaded first)
    expect(review()).toMatchObject({ kind: 'remote', hosts: ['idle', 'warm', 'hot'] });
    expect(rows().map(r => [r.kind, r.chosen])).toEqual(['pregate-light', 'heavy-remote', 'tsc', 'review-body'].map(k => [k, 'idle']));
    seed([0.6, 0.1, 0.4]);
    expect(review()).toMatchObject({ hosts: ['idle', 'warm', 'hot'] });
    expect(rows().at(-1).top.map((r: { score: number }) => r.score)).toEqual([expect.any(Number), expect.any(Number), expect.any(Number)]);
    seed([0.6, 0.1, 0.4], false, 0);
    expect(review()).toMatchObject({ hosts: ['warm', 'hot'] });
    expect(rows().at(-1).skipped.idle).toContain('RAM');
    seed([0.6, 0.1, 0.4]);
    const capacity = 1; // 출처: #39745 slot-lease.test.ts · E7 · one lease fills the synthetic host
    const past = new Date(now - 60_000);
    recordSlotCapacityPolicy({ kind: 'host', host: 'idle', capacity }, past, ledger);
    const lease = (at: Date, requestId: string) => requestSlotLease({ kind: 'host', host: 'idle', requestId,
      runId: requestId, consumer: 'test', purpose: 'gate', ttlMs: 30_000,
      env: { imageFresh: true, namespace: 'test', providersAvailable: 1 } },
      { path: ledger, now: at, policy: { capacity, writtenBy: 'RES' } });
    expect(lease(past, 'expired').status).toBe('granted');
    expect(review()).toMatchObject({ hosts: ['idle', 'warm', 'hot'] });
    seed([0.6, 0.1, 0.4], true);
    expect(review()).toMatchObject({ hosts: ['warm', 'hot'] });
    expect(rows().at(-1).skipped.idle).toContain('stale');
    seed([0.6, 0.1, 0.4]);
    expect(lease(new Date(), 'active').status).toBe('granted');
    // a gate job's slot lease takes no review room either: that host only ranks last
    expect(review()).toMatchObject({ hosts: ['warm', 'hot', 'idle'] });
    seed([2, 1, 1.2], false, 0, 0);
    expect(review().kind).toBe('wait');
    expect(rows().at(-1)).toMatchObject({ chosen: null, why: expect.stringContaining('queued') });
    seed([2, 1, 1.2]);
    const policy = loadTscRadiusPolicy().slots;
    let entries: SlotEntry[] = [];
    let clock = now;
    let localGb = 256;
    let alive = true;
    let identity: string | undefined = 'original';
    const ports: SlotPorts = {
      now: () => clock, alive: () => alive, identity: () => identity, retainOnOwnerDeath: true,
      memory: () => slotMemory({ totalGb: 256, availableGb: localGb }, 'hot', clock),
      lock: () => true, unlock() {}, read: () => entries, write: e => { entries = e; }, sleep() {}, log() {},
    };
    const take = (pid: number, gb?: number) => acquireSlot('land-full', { pid, owner: String(pid), gb }, ports, policy, 0);
    expect(ports.memory().availableGb).toBe(189);
    localGb = 0;
    expect(take(1)).toMatchObject({ ok: false, why: expect.stringContaining('mem available 0') });
    localGb = 256;
    // Both reservations fit before either compiler has allocated its peak RSS.
    expect(take(2, 120).ok).toBe(true);
    expect(take(3, 120).ok).toBe(true);
    expect(take(4)).toMatchObject({ ok: false, why: expect.stringContaining('ledger full: 2 running ≈ 240 GB') });
    clock += policy.leaseSec['land-full'] * 1000 + 1;
    expect(take(5).ok).toBe(false);
    identity = undefined;
    expect(take(6).ok).toBe(false);
    expect(entries.map(e => e.pid)).toEqual([2, 3]);
    alive = false;
    expect(take(7).ok).toBe(true);
    expect(entries.map(e => e.pid)).toEqual([7]);
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'missing');
    expect(review().kind).toBe('wait');
    expect(rows().at(-1).why).toContain('queued');
  } finally {
    for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(['M1 lane', 'M2 express', 'M3 skipped', 'M4 refused as busy'])('dispatchOnce preserves %s', scenario => {
  const root = mkdtempSync('/tmp/desk-placement-');
  const ledger = join(root, 'world.jsonl');
  const saved = process.env.RESOURCE_FACTS_LEDGER;
  process.env.RESOURCE_FACTS_LEDGER = ledger;
  try {
    const now = Date.now(), at = new Date(now).toISOString();
    const express = DEFAULT_HOSTS.find(h => h.roles.includes('gate'))!.host;
    const hosts = scenario === 'M1 lane' ? ['idle'] : scenario === 'M2 express' ? [express, 'idle'] : ['hot', 'idle', 'warm'];
    for (const host of hosts) recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian',
      actor: { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, owner: 'RES',
        meta: { roles: scenario === 'M1 lane' ? ['review'] : ['gate'], health: 'healthy', registryHealth: 'ready',
          ncpu: 32, load1: host === express ? 16 : 1, memAvailGb: 123, factsAt: at } } }], ledger);
    resetResourceFactsCache();
    const store = liveDeskStore(root);
    const policy = loadJobKinds();
    const kind = 'pregate-light';
    const spec = policy.kinds.get(kind)!;
    const kinds = { ...policy, kinds: new Map(policy.kinds).set(kind, scenario === 'M1 lane' ? { ...spec, lane: 'review' } : spec) };
    const { job } = submit(store, kinds, { kind, by: 'OP', params: { pr: '42', head: 'a'.repeat(40),
      changed_files: scenario === 'M2 express' ? 'docs/example.md' : '', avoid_hosts: scenario === 'M3 skipped' ? 'idle' : '' } }, now);
    // A server that just refused this job as busy rests for it while another one of the lane, a full one too, could take it.
    if (scenario === 'M4 refused as busy') store.write({ ...job, busyAt: { idle: at } });
    const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'caller', alive: () => true, kill() {},
      place: gatePlacement(now, store), launch: () => 1, hostEligible: host => host !== 'hot',
      room: () => hosts.map(host => ({ host, free: host === 'warm' ? 0 : 1 })) });
    const events = readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (scenario === 'M1 lane') expect(report.launched.map(j => j.host)).toEqual(['idle']);
    if (scenario === 'M2 express') {
      expect(report.launched.map(j => j.host)).toEqual([express]);
      expect(events.find(e => e.ev === 'desk-slot')).toMatchObject({ key: job.key, host: express, slot: 'express' });
    }
    if (scenario === 'M3 skipped') {
      expect(report.launched).toEqual([]);
      expect(events.find(e => e.ev === 'placement')).toMatchObject({ key: job.key, chosen: null,
        skipped: { hot: 'job ineligible', idle: 'avoided', warm: 'room-0' } });
    }
    if (scenario === 'M4 refused as busy') {
      expect(report.launched).toEqual([]);
      expect(events.find(e => e.ev === 'placement')).toMatchObject({ skipped: { idle: 'refused as busy just now', warm: 'room-0' } });
    }
  } finally {
    if (saved === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = saved;
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
});
