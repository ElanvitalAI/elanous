import assert from 'node:assert/strict';
import { stageSlotsTick, type LaneHost } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000;
const hosts: LaneHost[] = Array.from({ length: 4 }, (_, i) => ({
  host: `h${i}`, ok: true, why: 'ok', capacity: null, active: 0, ncpu: 16, load1: 0,
}));
const fleetSig = (at: number, waiting: number, cap: number) => [
  { at: new Date(at).toISOString(), stage: 'fleet-impl', source: 'fleet', waiting, running: 0, cap, done: 0, refused: {} },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50570-2',
  title: 'fleet-impl uses cooldown_min 20 from stage-slots.yaml across consecutive demand ticks',
  async run({ recorder }) {
    const policy = liveStageSlotsPolicy();
    const fleet = policy.stages['fleet-impl'];
    assert.equal(fleet?.cooldownMin, 20, 'stage-slots.yaml#fleet-impl.cooldown_min must be 20');
    const t0 = Date.parse('2026-12-23T05:00:00Z');
    const r1 = stageSlotsTick({ now: t0, policy, signalRows: fleetSig(t0, 6, 1), prev: null, hosts, ghShareLeft: null, fleetRoom: 40 });
    const p1 = (r1.snapshot.stages['fleet-impl'] as { cap: number; blocked: string | null } | undefined);
    assert.equal(p1?.cap, 6);

    const t1 = t0 + 10 * MIN;
    const r2 = stageSlotsTick({ now: t1, policy, signalRows: fleetSig(t1, 10, 6), prev: r1.snapshot, hosts, ghShareLeft: null, fleetRoom: 40 });
    const p2 = (r2.snapshot.stages['fleet-impl'] as { cap: number; blocked: string | null } | undefined);
    assert.equal(p2?.cap, 6, 'demand branch must hold cap during cooldown');
    assert.equal(p2?.blocked, 'cooldown');

    const t2 = t0 + 20 * MIN;
    const r3 = stageSlotsTick({ now: t2, policy, signalRows: fleetSig(t2, 10, 6), prev: r2.snapshot, hosts, ghShareLeft: null, fleetRoom: 40 });
    const p3 = (r3.snapshot.stages['fleet-impl'] as { cap: number; blocked: string | null } | undefined);
    assert.equal(p3?.cap, 10, 'cap must update once 20m cooldown elapses');
    assert.equal(p3?.blocked, null);
    recorder.event('corefix.50570.2', { caps: [p1?.cap, p2?.cap, p3?.cap] });
    return { ok: true as const };
  },
}];
