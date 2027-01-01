import { fleetMissionRoom } from '../../../kit/stage-slots/live.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { parseStageSlotsPolicy, stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { queueSignals } from '../../../kit/stage-slots/queues.js';
import type { SimWorldScenario } from '../types.js';

// First slice: real queue reader → M4 allocator → fleet placement/ledger.
// Spot onboarding, union routing and landing KPI are intentionally not certified here.
export function runFleetCoevolveProof() {
  const w = world(undefined, 'fleet-m4-', { goals: 200, mission: true });
  const root = w.d.dir;
  try {
    const dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    for (const file of ['ledger.json', 'execution.json'])
      writeFileSync(join(dir, file), readFileSync(join(root, file)));
    const policy = parseStageSlotsPolicy(parse(readFileSync(join(import.meta.dir,
      '../../../../graphs/policies/stage-slots.yaml'), 'utf8')));
    let now = +w.d.now + 60_000;
    const gate = liveReadinessGate(now);
    const readiness = { verdict: 'ready' as const, at: new Date(now).toISOString(), failed: [],
      passed: ['repo_fresh', 'disk', ...gate.contract!.checks.keys()], repoLagH: 0 };
    const host: HostFact = { host: 'synthetic-mission', roles: ['hand'], paid: false, paidApproved: false,
      hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger',
      readiness, capability: healMeasurements(readiness, {}) };
    assert.equal(fleetMissionRoom([host], now), 1);
    // FLEET-IMPL-CAP-PER-HOST-SLOTS: goals the hosts can run, not hosts.
    const spot: HostFact = { ...host, host: 'synthetic-spot', preemptible: true, memAvailGb: 30 };
    const perSpot = 5; // The spot has room for five light subagents, not just two missions.
    assert.equal(fleetMissionRoom([spot], now), perSpot, 'A spot has room for five light subagents');
    const big = { ...host, ncpu: 32 };
    assert.equal(fleetMissionRoom([big, spot], now), fleetMissionRoom([big], now) + perSpot, 'Host rooms add up');
    assert.ok(fleetMissionRoom([big, spot], now) > 2, 'The room is goals, not hosts');
    assert.equal(fleetMissionRoom([{ ...host, ncpu: null }], now), 1, 'An unmeasured host keeps one');
    assert.equal(fleetMissionRoom([{ ...host, capability: {} }], now), 0, 'Roles alone cannot supply room');
    assert.equal(fleetMissionRoom([{ ...host, health: 'reserved' }], now), 0);
    assert.equal(fleetMissionRoom([host], now + 24 * 60 * 60_000), 0, 'Stale evidence cannot supply room');
    const signals = queueSignals(root, now, policy, null);
    assert.equal(signals.find(r => r.stage === 'fleet-impl')?.waiting, 200);
    assert.deepEqual(signals.find(r => r.stage === 'fleet-impl')?.waitMinutes, Array(200).fill(1));
    const measure = (room: number, prev: unknown) => stageSlotsTick({ now, policy,
      signalRows: queueSignals(root, now, policy, prev), prev, hosts: [], ghShareLeft: null, fleetRoom: room }).snapshot;
    const closed = measure(0, null);
    const stage = (snapshot: typeof closed) => snapshot.stages['fleet-impl'] as { cap: number; room: number; blocked: string };
    assert.equal(stage(closed).cap, 0);
    assert.equal(stage(closed).blocked, 'host-room');
    let snapshot = closed;
    const d = { ...w.d, dir, ports: { ...w.d.ports, implementationCap: () => stage(snapshot).cap } };
    nodePlace(d);
    assert.equal(w.missions.length, 0);
    const duringCooldown = measure(2, closed);
    assert.equal(stage(duringCooldown).cap, 1, 'Recovered room restores the floor before cooldown expires');
    now += 20 * 60_000; // The fleet stage's cooldown expires before it can grow.
    snapshot = measure(2, closed);
    assert.equal(stage(snapshot).cap, 2);
    nodePlace(d);
    assert.equal(w.missions.length, 2);
    nodePlace(d);
    assert.equal(w.missions.length, 2, 'Repeated ticks cannot exceed the cap');
    now += 20 * 60_000;
    snapshot = measure(3, snapshot);
    nodePlace(d);
    assert.equal(w.missions.length, 3, 'M4 growth must reach placement');
    const ledger = readLedger(d);
    assert.equal(Object.values(ledger.batches).filter(b => b.state === 'placed').length, 3);
    assert.equal(Object.values(ledger.goals).filter(g => g.status === 'verified').length, 197);
    // Missing queue data is unknown, not an empty queue observation.
    rmSync(join(dir, 'ledger.json'));
    assert.equal(queueSignals(root, now, policy, snapshot).some(r => r.stage === 'fleet-impl'), false);
    return { ok: true as const };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-M4-M5-SPOT-COEVOLVE-PROOF',
  title: 'Fleet queue pressure and M4 slots control real fleet placement',
  run: async () => runFleetCoevolveProof(),
}];
