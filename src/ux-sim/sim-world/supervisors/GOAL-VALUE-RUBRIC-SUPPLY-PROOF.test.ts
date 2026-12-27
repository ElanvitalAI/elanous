import { freeName, consumeScale } from '../../../res-graphs/machine-scale.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { councilHomeOf, runCapacityCouncil, liveCouncilIo } from '../../../kit/stage-capacity/council-node.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { nodeLaunch, nodeWatch, runSpotNode } from '../../../res-graphs/spot-workers.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { valuePolicy } from '../../../kit/resource-facts/supply-value.js';

test('supply values remain registered through the operating-value door', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'supply-ops-'));
  try {
    expect(valuePolicy(stateRoot).low).toBe(0.7);
    expect((await setOpsValue({ key: 'supply-value.yaml#low', value: 0.8, by: 'GUARDIAN', why: 'Test supply value' }, { stateRoot })).ok).toBe(true);
    expect(valuePolicy(stateRoot).low).toBe(0.8);
    expect((await setOpsValue({ key: 'supply-value.yaml#low', value: 2, by: 'GUARDIAN', why: 'Test bounds' }, { stateRoot })).ok).toBe(false);
    expect(valuePolicy(stateRoot).low).toBe(0.8);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

function scene() {
  const stateRoot = mkdtempSync(join(tmpdir(), 'value-'));
  const w = spotWorld(stateRoot, { now: new Date(), stageSlots: () => ({ stages: { test: { queueDepth: 5, lane: { roomAll: 0 } } } }) });
  const d = w.deps(), cards: string[] = [], drains: string[] = [];
  const at = w.now.toISOString();
  const host: HostFact = { host: 'owned', roles: ['gate'], hq: false, paid: false, paidApproved: false, health: 'healthy',
    ncpu: 10, load1: 1, memAvailGb: 64, loadAt: at, source: 'ledger', note: null, priority: 1,
    readiness: { at, verdict: 'ready', failed: [], passed: ['base', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn'] } };
  const hosts = [host];
  d.machineScale = { stateRoot, world: () => ({ hosts }) };
  d.raiseCard = c => !!cards.push(c.title);
  d.newWorkHold = () => null;
  d.lifecycleIdle = async h => { drains.push(h); };
  return { w, d, hosts, host, cards, drains, stateRoot, close() { w.restoreEnv(); rmSync(stateRoot, { recursive: true, force: true }); } };
}

test('spot needs every capable local in band, including the direct launch door', async () => {
  const { w, d, hosts, host, stateRoot, close } = scene();
  try {
    await runSpotNode('facts', d);
    const offer = d.policy.offers.find(o => o.market === 'spot')!;
    hosts.push({ ...host, host: 'busy', load1: 8 });
    expect((await nodeLaunch(d, offer)).outcome).toBe('none');
    expect(w.calls.some(c => c.startsWith('launch:'))).toBe(false);
    hosts.shift();
    expect((await nodeLaunch(d, offer)).outcome).toBe('ok');
    expect(w.fleet().workers[0]?.market).toBe('spot');
    const rows = readFileSync(join(stateRoot, 'supply-value/decisions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows).toContainEqual(expect.objectContaining({ tier: 'local', local: expect.arrayContaining([
      expect.objectContaining({ host: host.host, load: 0.1, status: 'idle' })]) }));
    expect(rows.at(-1)).toMatchObject({ tier: 'spot', local: [{ host: 'busy', status: 'band' }], expiry: null });
  } finally { close(); }
});

for (const restored of [true, false]) test('fixed requires a HEAL ETA and drains on ' + (restored ? 'recovery' : 'expiry'), async () => {
  const { w, d, hosts, host, cards, drains, stateRoot, close } = scene();
  try {
    for (const k of ['max_fixed_gate', 'max_fixed_test_shard', 'cooldown_min', 'demand_threshold'])
      expect((await setOpsValue({ key: 'machine-lifecycle.yaml#' + k, value: 2, by: 'GUARDIAN', why: 'Sim bounds' }, { stateRoot })).ok).toBe(true);
    expect((await setOpsValue({ key: 'machine-lifecycle.yaml#buy_fixed', value: 1, by: 'GUARDIAN', why: 'Sim bounds' }, { stateRoot })).ok).toBe(true);
    expect((await setOpsValue({
      key: 'machine-lifecycle.yaml#max_fixed',
      value: 5,
      by: 'GUARDIAN',
      why: 'Sim bounds',
    }, { stateRoot })).ok).toBe(true);
    const offer = [...d.policy.offers, ...d.policy.replaceOffers].find(o => o.market === 'on-demand' && o.imageFamily)!;
    const targetHost = freeName(offer.provider, new Set());
    recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at: w.now.toISOString(),
      actor: { kind: 'vm', id: 'vm:' + targetHost, host: targetHost, mode: 'owner', meta: { justification: {
        workKind: 'test', spotUnfitReason: 'non-resumable writer', majorReason: 'local repair',
        reviewDate: new Date(+w.now + 2 * 86_400_000).toISOString().slice(0, 10),
      } } } }], resourceLedgerPath(stateRoot));
    hosts[0] = { ...host, registryHealth: 'degraded' };
    await runSpotNode('facts', d); await consumeScale(d);
    expect(cards).toEqual(['Fixed VM request held']);
    expect(w.calls.some(c => c.startsWith('launch:'))).toBe(false);
    w.tick(1); d.now = w.now;
    hosts[0] = { ...host, registryHealth: 'sanitizing', guardian: { restoreEta: new Date(+w.now + 7200000).toISOString() } };
    const world = d.machineScale!.world;
    d.machineScale!.world = () => ({ hosts: [...world().hosts, ...Object.keys(w.registry).map(name => ({ ...host, host: name, paid: true, paidApproved: true }))] });
    await runSpotNode('facts', d); await consumeScale(d);
    expect(w.fleet().workers).toHaveLength(1);
    const vm = w.fleet().workers[0]!;
    expect(vm.bridge).toMatchObject({ host: host.host, expiry: new Date(+w.now + 8100000).toISOString() });
    const decisions = readFileSync(join(stateRoot, "supply-value/decisions.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(decisions).toContainEqual(expect.objectContaining({ tier: "hold", justification: "Missing active HEAL bridge" }));
    expect(decisions.at(-1)).toMatchObject({ bundle: "gate", tier: "fixed", bridge: vm.bridge, expiry: vm.bridge!.expiry });
    await nodeWatch(d);
    expect(drains).toEqual([]);
    w.tick(1); d.now = w.now;
    await nodeWatch(d);
    const measured = JSON.parse(readFileSync(join(stateRoot, 'supply-value/latest.json'), 'utf8'));
    expect(measured.kpi).toMatchObject({ validPct: 100, unjustifiedHours: 0, fixed: 1 });
    expect(measured.kpi.validHours).toBeCloseTo(1 / 60);
    if (restored) hosts[0] = host;
    else { w.tick(134); d.now = w.now; }
    await nodeWatch(d);
    expect(drains).toEqual([vm.host]);
  } finally { close(); }
}, 30000);

test('placement scores headroom, then capability freshness and rejects degraded hosts', () => {
  const { host, stateRoot, close } = scene();
  try {
    const now = Date.now();
    const facts = [{ ...host, host: 'older', readiness: { ...host.readiness!, at: new Date(now - 60000).toISOString() } },
      { ...host, host: 'bad', registryHealth: 'degraded' }, { ...host, host: 'paid', paid: true, paidApproved: true, preemptible: true }, host];
    const pick = gatePlacement(now, { event() {} }, stateRoot, { facts, slots: null });
    expect(pick({ purpose: 'pregate', kind: 'tsc', candidates: facts })).toEqual(['owned', 'older', 'paid']);
  } finally { close(); }
});

test('first placement proceeds when the only ready gate has load/core >= 0.9', () => {
  const { host, stateRoot, close } = scene();
  try {
    const now = Date.now();
    const overloaded: HostFact = { ...host, host: 'busy-gate', ncpu: 10, load1: 9.5, loadAt: new Date(now).toISOString() };
    const pick = gatePlacement(now, { event() {} }, stateRoot, { facts: [overloaded], slots: null });
    expect(pick({ purpose: 'pregate', kind: 'tsc', candidates: [overloaded] })).toEqual([]);
    expect(pick({ purpose: 'pregate', kind: 'tsc', first: true, candidates: [overloaded] })).toEqual(['busy-gate']);
    const atCeiling: HostFact = { ...overloaded, host: 'ceiling-gate', load1: 9 };
    const pickCeiling = gatePlacement(now, { event() {} }, stateRoot, { facts: [atCeiling], slots: null });
    expect(pickCeiling({ purpose: 'pregate', kind: 'tsc', candidates: [atCeiling] })).toEqual([]);
    expect(pickCeiling({ purpose: 'pregate', kind: 'tsc', first: true, candidates: [atCeiling] })).toEqual(['ceiling-gate']);
  } finally { close(); }
});

test('WATCH reports wrong order to GUARDIAN and council integrates observed work and VM hours', async () => {
  const { w, d, hosts, host, stateRoot, close } = scene();
  try {
    const incidents: string[] = [];
    d.incident = { raise(i) { incidents.push(i.owner); return 'raised'; } };
    d.onDemandVms = () => ['interruptible', 'permanent'].map(name =>
      ({ host: name, status: 'running', hourlyUsd: 1, protect: false, inMap: true, provider: 'sim' }));
    hosts.push({ ...host, host: 'interruptible', paid: true, preemptible: true }, { ...host, host: 'permanent', paid: true });
    d.placedBatches = () => ({ interruptible: 2 });
    d.deskRunning = () => ({ interruptible: 1, permanent: 1 });
    d.runRateUsd = () => 2;
    d.landed = () => 4;
    // Thirteen boundaries delimit twelve five-minute intervals. The first quarter is idle.
    for (const load1 of [1, 1, 1, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8]) {
      d.now = w.now;
      hosts[0] = { ...host, loadAt: w.now.toISOString(), load1 };
      await nodeWatch(d);
      w.tick(5);
    }
    expect(incidents).toEqual(['GUARDIAN', 'GUARDIAN', 'GUARDIAN']);
    const latest = JSON.parse(readFileSync(join(stateRoot, 'supply-value/latest.json'), 'utf8'));
    expect(latest.kpi).toEqual({ localPct: 75, spotPct: 75, validPct: 0, validHours: 0, unjustifiedHours: 1, fixed: 1, usdPerPr: 0.5 });
    const home = councilHomeOf(stateRoot);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'agenda.json'), JSON.stringify({ at: d.now.toISOString(), table: { stages: [], organs: [], verdict: {} } }));
    const result = await runCapacityCouncil({ nodeInput: { operation: 'minutes' }, input: { vars: { stateRoot } }, outputs: {} },
      { ...liveCouncilIo, now: () => +d.now });
    expect(result.minutes).toContain('spot share 75.00%');
  } finally { close(); }
}, 30000);
