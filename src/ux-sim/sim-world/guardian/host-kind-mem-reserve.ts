// HOST-KIND-MEM-RESERVE — Gate-only spot hosts keep a lower mem reserve so a 32 GB spot takes one tsc; hand-role spots keep the full reserve
// Done when: the policy carries a reserve per host kind · a gate-only 32 GB spot takes one tsc slot · a hand-role spot keeps the existing reserve.
// Drives the REAL land-check slot gate (runRemoteCheck ⊕ slotVerdict ⊕ orderByTscMemory ⊕ the shipped land-checks-remote.yaml) against
// fake hosts: one probe answer per host, host kind from resource-facts rows (reserveKindOf). Expectations are independent literals.
import { join } from 'node:path';
import { loadLandChecksPolicy, memFloorGb, orderByTscMemory, reserveKindOf, runRemoteCheck, slotVerdict, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import type { SimWorldScenario } from '../types.js';

const kb = (gb: number): number => Math.round(gb * 1048576);
const probeOf = (totalGb: number, availGb: number, tsc = 0): string => `${kb(totalGb)}\n${kb(availGb)}\n${tsc}\n0`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-KIND-MEM-RESERVE',
    title: "Gate-only spot hosts keep a lower mem reserve so a 32 GB spot takes one tsc; hand-role spots keep the full reserve",
    async run(ctx) {
      const policy = loadLandChecksPolicy();
      const slots = policy.slots;
      if (!slots) return { ok: false, reason: 'policy has no slots', diff: 'land-checks-remote.yaml slots: missing' };

      // world facts: three 32 GB hosts at 24.5 GB available (12-13 m7g) — a gate-only spot, a hand-role spot, a permanent seat host
      const facts: Record<string, { preemptible?: boolean; roles: string[] }> = {
        'spot-gate': { preemptible: true, roles: ['gate', 'test'] },
        'spot-hand': { preemptible: true, roles: ['gate', 'test', 'hand'] },
        'seat-host': { roles: ['gate', 'test', 'hand'] },
      };
      const kinds = Object.fromEntries(Object.entries(facts).map(([h, f]) => [h, reserveKindOf(f)]));
      const probe = probeOf(31, 24.5);
      const ran: string[] = [];
      const io: RemoteIo = {
        createBundle: () => join(ctx.universeRoot, 'fake.bundle'), copy: () => true, removeLocal: () => {}, now: () => 1_000_000,
        probe: () => ({ status: 0, stdout: probe }),
        hostKind: host => reserveKindOf(facts[host]),
        ssh: host => { ran.push(host); return { status: 0, stdout: 'TSC_PREFLIGHT result=passed\n', stderr: '' }; },
      };
      const check = (host: string) => runRemoteCheck('tsc', { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: ctx.universeRoot, hosts: [host] }, io, { ...policy, slots: { ...slots, waitSec: 0 } });
      const gate = check('spot-gate'); const hand = check('spot-hand'); const seat = check('seat-host');

      // the same verdict at ~29 GB available · and a 16 GB gate spot that can never take a tsc
      const at29 = slotVerdict('tsc', probeOf(31, 29), slots, 'gate-spot');
      const small = slotVerdict('tsc', probeOf(16, 14), slots, 'gate-spot');
      const handAt29 = slotVerdict('tsc', probeOf(31, 29), slots, 'hand-spot');

      // the pre-tsc memory pool: only the gate-only spot clears the floor at 24.5 GB
      const pool = await orderByTscMemory(['spot-gate', 'spot-hand', 'seat-host'], async () => ({ status: 0, stdout: probe }), slots, h => reserveKindOf(facts[h]));

      const observed = {
        kinds, ran, gate: gate.status, hand: hand.status, seat: seat.status, handWhy: hand.tried[0]?.why,
        policy: { reserve: slots.memReserveGb, gateSpot: slots.memReserveGateSpotGb, floors: [memFloorGb('tsc', slots), memFloorGb('tsc', slots, 'gate-spot'), memFloorGb('tsc', slots, 'hand-spot')] },
        at29: { ok: at29.ok, cap: at29.cap, why: at29.why }, handAt29: { ok: handAt29.ok, cap: handAt29.cap }, small: { ok: small.ok, cap: small.cap },
        pool: pool.ordered, short: pool.short.map(s => s.host),
      };
      ctx.recorder.event('host-kind-reserve', observed);

      const checks = [
        // policy: a reserve per host kind (YAML values, not code literals)
        slots.memReserveGb === 16 && slots.memReserveGateSpotGb === 8,
        kinds['spot-gate'] === 'gate-spot' && kinds['spot-hand'] === 'hand-spot' && kinds['seat-host'] === 'permanent',
        observed.policy.floors[0] === 25 && observed.policy.floors[1] === 17 && observed.policy.floors[2] === 25,
        // gate-only 32 GB spot: one tsc slot at 24.5 GB (before: short of the 25 floor) and at ~29 GB
        gate.status === 'passed' && gate.host === 'spot-gate' && ran.length === 1 && ran[0] === 'spot-gate',
        at29.ok && at29.cap === 2 && at29.why === 'slot 1/2',
        // a hand-role spot and a permanent seat host keep the existing 16 GB reserve: same 24.5 GB is short
        hand.status === 'unmeasured' && seat.status === 'unmeasured' && (hand.tried[0]?.why ?? '').endsWith('< 9 + 16 reserve'),
        handAt29.ok && handAt29.cap === 1,
        // a 16 GB gate spot is still tsc cap 0
        !small.ok && small.cap === 0,
        pool.ordered.length === 1 && pool.ordered[0] === 'spot-gate' && pool.short.length === 2,
      ];
      return checks.every(Boolean) ? { ok: true } : { ok: false, reason: 'host-kind mem reserve differs', diff: JSON.stringify({ checks, observed }) };
    },
  },
];
