// HAND-SPOT-NO-GATE-RESERVE (#51920): a spot rented to implement keeps no cores for gates.
// Real: gatePlacement, capabilityView/healMeasurements, liveReadinessGate and placementPolicy. Stand-ins: clock and host facts.
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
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

    return { ok: true };
  },
}];
