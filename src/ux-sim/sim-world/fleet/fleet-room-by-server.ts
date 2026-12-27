import assert from 'node:assert/strict';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { fleetRoomRows, fleetStageRoom, type Inflight } from '../../../kit/stage-slots/live.js';
import { missionFact } from '../supervisors/GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const now = +new Date('2026-12-23T11:06:09.000Z');
/** A cloud spot rented for checks: 16 cores, no hand role, because its image has no proof yet. */
export function spot(host: string, o: Partial<HostFact> = {}): HostFact {
  const f = missionFact(host, now, false);
  const readiness = { ...f.readiness!, passed: [...(f.readiness!.passed ?? []).filter(id => !['codex_mirror', 'gh_auth', 'brain_login'].includes(id)), 'relay_status', 'data_disk'] };
  return { ...f, readiness, capability: healMeasurements(readiness, null), roles: ['gate', 'test', 'test-shard'], paid: true, preemptible: true, ncpu: 16, load1: 11, memAvailGb: 60, loadAt: new Date(now).toISOString(), ...o };
}
const admitted = (f: HostFact, proof: boolean) => gatePlacement(now, { event() {} }, undefined, { slots: null, facts: [f], evidence: [f] })(
  { purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', body: 'child-harness', candidates: [{ host: f.host, proof }] });
const seats = (facts: HostFact[], running: Inflight = new Map()) => Object.fromEntries(fleetRoomRows(facts, now, running).map(r => [r.host, r.free || r.why]));

export const roomScenes: Record<string, () => void> = {
  'checks on the spot that is to prove its image do not keep its one goal out': () => {
    assert.deepEqual(admitted(spot('spot-proof'), true), ['spot-proof']);
  },
  'without a proof request a check machine still takes no goal': () => {
    assert.deepEqual(admitted(spot('spot-check'), false), []);
  },
  'a server that is really full takes no proof goal either': () => {
    assert.deepEqual(admitted(spot('spot-full', { load1: 64 }), true), []);
    assert.deepEqual(admitted(spot('spot-no-memory', { memAvailGb: 2 }), true), []);
  },
  'a permanent check server keeps its cores for checks, whatever is asked': () => {
    const fixed: HostFact = { ...missionFact('fixed', now, false), roles: ['gate', 'hand'], ncpu: 16, load1: 11, memAvailGb: 60, loadAt: new Date(now).toISOString() };
    assert.deepEqual(admitted(fixed, true), []);
  },
  'each server says how many goals it takes, or what closes it': () => {
    const hand = spot('spot-hand', { roles: ['gate', 'hand'], load1: 1 });
    const facts = [hand, spot('spot-unproven', { load1: 1 }), { ...hand, host: 'spot-hot', load1: 16 }, { ...hand, host: 'spot-small', memAvailGb: 3 }];
    const got = seats(facts);
    assert.ok(Number(got['spot-hand']) > 0);
    assert.match(String(got['spot-unproven']), /no role hand/);
    assert.deepEqual([got['spot-hot'], got['spot-small']], ['processor full', 'memory full']);
    // The rows and the cap are one number.
    assert.equal(fleetStageRoom(facts, now, new Map(), 5), 5 + Number(got['spot-hand']));
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-ROOM-BY-SERVER',
  title: 'The fleet room is told by server, and checks do not keep the proof goal out of the spot that is to prove its image',
  async run(ctx) {
    for (const [name, scene] of Object.entries(roomScenes)) {
      try { scene(); } catch (error) { throw new Error(`${name}: ${String(error)}`); }
      ctx.recorder.event('fleet-room', { scene: name });
    }
    return { ok: true };
  },
}];
