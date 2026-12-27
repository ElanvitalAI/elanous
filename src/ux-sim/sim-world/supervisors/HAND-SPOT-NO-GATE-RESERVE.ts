// HAND-SPOT-NO-GATE-RESERVE (#51920): a spot rented to implement keeps no cores for gates.
// Real: gatePlacement, capabilityView/healMeasurements, liveReadinessGate and placementPolicy. Stand-ins: clock and host facts.
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import type { HostFact, HostRole } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-SPOT-NO-GATE-RESERVE',
  title: 'An 8-core implement spot keeps no cores for gates and takes fleet work when free',
  async run(ctx) {
    const now = Date.now();
    const at = new Date(now).toISOString();
    const readiness = {
      verdict: 'ready' as const,
      at,
      failed: [],
      repoLagH: 0,
      passed: [
        'base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror',
        'gh', 'gh_auth', 'mission_launch', 'impl_role', 'worker_identity',
        'root_disk', 'root_scratch', 'data_disk', 'repo_fresh', 'relay_status',
        'brain_login', 'pty_spawn', 'unheld', 'tailnet_name',
      ],
    };
    const host = (name: string, o: {
      roles?: readonly HostRole[];
      paid?: boolean;
      preemptible?: boolean;
      ncpu?: number;
      load1?: number;
    }): HostFact => ({
      host: name,
      roles: o.roles ?? ['gate', 'hand'],
      paid: o.paid ?? false,
      paidApproved: o.paid ?? false,
      ...(o.preemptible ? { preemptible: true } : {}),
      hq: false,
      health: 'healthy',
      priority: 0,
      ncpu: o.ncpu ?? 8,
      loadAt: at,
      load1: o.load1 ?? 1,
      memAvailGb: 64,
      diskFreeMb: 128 * 1024,
      note: null,
      source: 'ledger',
      readiness,
      capability: healMeasurements(readiness, null),
    });

    const place = (facts: HostFact[], key: string) => {
      const events: Array<Record<string, unknown>> = [];
      const order = gatePlacement(
        now,
        { event(row) { events.push(row); ctx.recorder.event('placement', row); } },
        ctx.universeRoot,
        { slots: null, facts, evidence: facts },
      )({
        purpose: 'ta-launch',
        kind: 'fleet-batch',
        action: 'fleet-goal',
        key,
        candidates: facts.map(f => ({ host: f.host })),
      });
      const event = events.filter(e => e.ev === 'placement').at(-1) ?? {};
      return { order, event, skipped: (event.skipped as Record<string, string> | undefined) ?? {} };
    };

    // C1: an 8-core implement spot with normal baseline load (7 free cores < gate_reserve_cores 8) receives fleet work.
    const freeSpot = host('spot-8c', { roles: ['gate', 'hand'], paid: true, preemptible: true, ncpu: 8, load1: 1 });
    const c1 = place([freeSpot], 'hand-spot-c1');
    equal(c1.order[0], 'spot-8c', `C1 expected spot-8c, observed ${c1.order[0] ?? 'no host'} (${c1.skipped['spot-8c'] ?? 'no refusal'})`);
    deepStrictEqual(c1.order, ['spot-8c']);
    equal('spot-8c' in c1.skipped, false);

    // E1: inputs that do not meet the completion condition are refused by the real entry point as fixed.
    const localGate = host('local-gate-8c', { roles: ['gate', 'hand'], paid: false, ncpu: 8, load1: 1 });
    const e1Local = place([localGate], 'hand-spot-e1-local');
    deepStrictEqual(e1Local.order, []);
    equal(e1Local.skipped['local-gate-8c'], 'gate cores reserved');

    const fullSpot = host('full-spot-8c', { roles: ['gate', 'hand'], paid: true, preemptible: true, ncpu: 8, load1: 16 });
    const e1Full = place([fullSpot], 'hand-spot-e1-full');
    deepStrictEqual(e1Full.order, []);
    equal(e1Full.skipped['full-spot-8c'], 'overloaded');

    const gateOnlySpot = host('gate-only-spot', { roles: ['gate'], paid: true, preemptible: true, ncpu: 8, load1: 1 });
    const e1GateOnly = place([gateOnlySpot], 'hand-spot-e1-gate-only');
    deepStrictEqual(e1GateOnly.order, []);
    equal(e1GateOnly.skipped['gate-only-spot'], 'tag-mismatch');

    const gateOnlyAll: Record<string, import('../../../kit/gate-desk/placement.js').PlacementRoom> = {};
    gatePlacement(now, { event() {} }, ctx.universeRoot, { slots: null, facts: [gateOnlySpot], evidence: [gateOnlySpot] })({
      purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: [{ host: gateOnlySpot.host }], explain: true, rooms: gateOnlyAll,
    });
    ok(gateOnlyAll[gateOnlySpot.host]?.all?.includes('gate cores reserved'), `expected gate cores reserved, observed ${JSON.stringify(gateOnlyAll[gateOnlySpot.host])}`);

    const fixedGate = host('fixed-gate-8c', { roles: ['gate', 'hand'], paid: true, ncpu: 8, load1: 1 });
    const fixed = place([fixedGate], 'hand-spot-e1-fixed');
    deepStrictEqual(fixed.order, []);
    equal(fixed.skipped[fixedGate.host], 'gate cores reserved');

    // Exercise each limit with a fresh candidate; no earlier refusal masks another.
    const limited = (name: string, changes: Partial<HostFact>, candidate: { inflight?: number; checksTypes?: boolean } = {}) => {
      const fact = { ...freeSpot, host: name, ...changes };
      const rooms: Record<string, import('../../../kit/gate-desk/placement.js').PlacementRoom> = {};
      const order = gatePlacement(now, { event() {} }, ctx.universeRoot, { slots: null, facts: [fact], evidence: [fact] })({
        purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', body: 'child-harness', candidates: [{ host: name, ...candidate }], rooms,
      });
      return { order, reason: rooms[name]?.why };
    };
    deepStrictEqual(limited('typecheck-control', { memAvailGb: 15 }, { checksTypes: false }).order, ['typecheck-control'], 'without the typecheck reserve this memory is enough');
    for (const [name, result, reason] of [
      ['memory', limited('memory', { memAvailGb: 1 }), 'below RAM floor'],
      ['typecheck-memory', limited('typecheck-memory', { memAvailGb: 15 }, { checksTypes: true }), 'batch cap'],
      ['disk', limited('disk', { diskFreeMb: 1 }), 'below disk floor'],
      ['concurrency', limited('concurrency', { diskFreeMb: 100000000 }, { inflight: 100 }), 'batch cap'],
    ] as const) {
      deepStrictEqual(result.order, [], `${name}: expected no assignment`);
      equal(result.reason, reason, `${name}: expected ${reason}, observed ${result.reason}`);
    }

    const e1Mixed = place([freeSpot, fullSpot, localGate], 'hand-spot-e1-mixed');
    deepStrictEqual(e1Mixed.order, ['spot-8c']);
    equal(e1Mixed.skipped['local-gate-8c'], 'gate cores reserved');

    // U1: synthetic event at the real gatePlacement entry point — real admission path, no shadow mode.
    const u1 = place([freeSpot], 'hand-spot-u1');
    deepStrictEqual(u1.order, ['spot-8c']);
    equal(u1.event.ev, 'placement');
    equal(u1.event.action, 'fleet-goal');
    equal(u1.event.kind, 'fleet-batch');
    equal(u1.event.key, 'hand-spot-u1');
    equal(u1.event.chosen, 'spot-8c');
    ok(typeof u1.event.why === 'string' && u1.event.why.includes('gate cores reserved'));

    equal(liveReadinessGate(now, [freeSpot]).contract?.placement?.actions['fleet-goal']?.gate_reserve_cores, 8, 'U1 requires an eight-core gate reservation');
    // A real conductor tick reads the queue and persists the assignment; only the remote launch is a stand-in.
    const dir = join(ctx.universeRoot, 'hand-spot-queue');
    mkdirSync(dir, { recursive: true });
    const goals = Array.from({ length: 290 }, (_, i) => ({ id: `queue-${i}`, version: 'v', kind: 'implement', world: 'fleet', priority: 'P0', title: `queue ${i}`, done: 'Synthetic proof', route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: `Synthetic work ${i}` }));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
    equal(Object.keys(readLedger({ dir }).goals).length, 290);
    const inputs = { slots: null, facts: [freeSpot], evidence: [freeSpot] };
    const launches: Array<{ host: string; goals: string[] }> = [];
    const ports: Partial<ConductorPorts> = {
      hosts: (_purpose, request) => request ? gatePlacement(now, { event(row) { ctx.recorder.event('placement', row); } }, ctx.universeRoot, inputs)({ ...request, purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', body: request.body ?? 'child-harness' }) : [freeSpot.host],
      resourceRoom: (h, n, body, bodies, checksTypes, proof) => fleetResourceRoom(h, n, body, now, ctx.universeRoot, inputs, { event() {} }, bodies, checksTypes, proof),
      preemptible: () => true, accountPin: () => ({ account: null, why: 'synthetic' }),
      launch: (h, _batch, rows) => { launches.push({ host: h, goals: rows.map(r => r.id) }); return { ok: true, detail: 'synthetic launch' }; },
    };
    nodePlace({ dir, ports: ports as ConductorPorts, policy: loadFleetConductorPolicy(), now: new Date(now), runId: 'hand-spot-u1' } satisfies ConductorDeps);
    ok(launches.some(l => l.host === freeSpot.host && l.goals.some(id => goals.some(g => g.id === id))), `expected queued goal launched on spot, observed ${JSON.stringify(launches)}`);
    ok(Object.values(readLedger({ dir }).batches).some(b => b.host === freeSpot.host && b.goals.some(id => goals.some(g => g.id === id))), 'expected persisted batch assignment');

    return { ok: true };
  },
}];
