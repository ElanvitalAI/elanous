// ROOM-WAIT-HAS-A-NAME — 12-23 21:27: 299 goals waited with one sentence, «every host that could take work is full», while 19 cloud servers without
// an image proof stood empty. Real code = the place tick, the server rows, GUARDIAN's look and its number. Fake outside = the servers' facts.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { guardianRoomTick, usdPerLand, type RoomWait } from '../../../kit/fleet-conductor/room-limits.js';
import { fleetRoomRows, type FleetStageCap } from '../../../kit/stage-slots/live.js';
import { writeGuardianTick } from '../../../kit/liaison/guardian-tick-record.js';
import { writeSituation } from '../../../kit/liaison/live.js';
import { coordinatorKpi } from '../../../loop-agent/v3/tick-kpi.js';
import type { SimWorldScenario } from '../types.js';
import { goal, world } from './fleet-place-in-two-minutes.js';
import { spot } from './fleet-room-by-server.js';

const MIN = 60_000; // not-policy: milliseconds in a minute
const policy = { lateMs: 20 * MIN, settleMs: 30 * MIN, restMs: 360 * MIN, freshMs: 30 * MIN, moneyMs: 10 * MIN, idsMax: 1, repairsMax: 2 };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOM-WAIT-HAS-A-NAME',
  title: 'Every goal without a seat names the limit that keeps it shut, and GUARDIAN answers for the minutes',
  async run({ universeRoot, recorder }) {
    const NOW = +new Date('2026-12-23T11:06:09.000Z'), facts = [spot('spot-a', { load1: 1 }), spot('spot-b', { load1: 1 }), spot('spot-kept', { load1: 1, health: 'reserved', roles: ['gate', 'hand'] })];
    const rows = fleetRoomRows(facts, NOW, new Map()), unproven = rows.filter(r => r.why?.startsWith('no role hand')), seats = unproven.reduce((n, r) => n + (r.shut ?? 0), 0);
    assert.equal(unproven.length, 2);
    assert.ok(seats > 0 && rows.every(r => r.free === 0), JSON.stringify(rows));
    const shut = rows.reduce((n, r) => n + (r.shut ?? 0), 0), ids = Array.from({ length: shut + 3 }, (_, i) => `G-${String(i).padStart(3, '0')}`);
    const w = world(universeRoot, 'room', { goals: ids.map(id => goal(id, 'verified')), batches: [], hosts: ['full'] }), state = dirname(dirname(w.dir));
    const read = <T>(name: string) => JSON.parse(readFileSync(join(w.dir, name), 'utf8')) as T;
    const cap: FleetStageCap = { cap: 0, limit: 'host-room', why: 'host room 0 · ceiling 128', ceiling: 128, rooms: () => rows };
    let extra = 0;
    const pass = async (min: number) => {   // a refill looks only when the queue changed
      const l = read<{ goals: object }>('ledger.json'), id = `N-${++extra}`;
      writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify({ ...l, goals: { ...l.goals, [id]: goal(id, 'verified') } }));
      Object.assign(w.d('x').ports, { implementationCap: () => cap });
      await w.refill(min);
      return read<RoomWait>('room-wait.json');
    };
    // The first look has nothing before it: not measured, never zero.
    const first = await pass(1);
    assert.equal(first.kpi.goal_room_wait_min, null);
    // Every goal has one limit; as many as the shut seats could take, and the rest need a new server.
    assert.equal(first.goals['no role hand'], seats);
    assert.equal(Object.values(first.goals).reduce((a, b) => a + b, 0), ids.length + 1);
    assert.equal(first.goals['every server is full'], ids.length + 1 - shut);
    const limits = Object.values(read<{ goals: Record<string, { wait?: { limit?: string } }> }>('ledger.json').goals).map(g => g.wait?.limit);
    assert.ok(limits.every(Boolean), JSON.stringify(limits.slice(0, 4)));
    // Ten minutes later: every goal that waited then waited ten minutes, so an hour holds sixty for each.
    const second = await pass(11);
    assert.equal(second.kpi.goal_room_wait_min, (ids.length + 1) * 60);
    // The tick stood still for an hour: that time was not looked at.
    assert.equal((await pass(71)).kpi.goal_room_wait_min, null);

    // GUARDIAN reads it, and the limit nobody works on becomes one repair. A new look at the same limit opens no second one.
    const repairs: string[] = [], at = (min: number) => new Date(+w.d('x', min).now), look = (min: number, usd: number | null) => guardianRoomTick(state, at(min), policy, { money: () => usd, repair: (code, said) => { repairs.push(`${code}|${said}`); } });
    const seen = look(72, 0.8);
    // One repair for each limit, all in this look.
    const mine = repairs.filter(r => r.startsWith('no role hand|'));
    assert.equal(JSON.stringify([repairs.length, mine.length, repairs.map(r => r.split('|')[0])]), JSON.stringify([1, 1, ['no role hand']]), JSON.stringify({ repairs, limits: second.limits, goals: second.goals, at: seen.at, held: seen.held }));
    assert.ok(mine[0]!.includes(`${seats} seats shut on 2 servers`), mine[0]);
    assert.deepEqual([seen.kpi.vm_usd_per_land, look(74, 9).kpi.vm_usd_per_land, look(84, 0.7).kpi.vm_usd_per_land], [0.8, 0.8, 0.7]);
    assert.equal(repairs.filter(r => r.startsWith('no role hand|')).length, 1);
    const stale = look(140, null);
    assert.deepEqual(stale.kpi, { goal_room_wait_min: null, vm_usd_per_land: null });

    // Its first number is this one, read from the picture all seats share, and an unmeasured one is not «met».
    const picture = (min: number) => writeSituation(state, { now: at(min).toISOString(), targets: { landsPerH: 20, greensPerH: 10 }, landsLastHour: 0, greensLastHour: 0, land: { readyToLand: 0, slots: 1 },
      hands: { free: [], holdingIdle: [] }, frozen: [], readyCells: 0, awaitingPregate: [] }, undefined, { reviewCap: () => 1 })?.goalRoomWaitMin;
    assert.equal(picture(140), null);
    assert.equal(coordinatorKpi('guardian', 'GUARDIAN', state, at(140))?.ok, null);
    await pass(150); await pass(160); look(161, 0.8);
    const waited = (ids.length + 4) * 60;
    assert.equal(picture(161), waited);
    const kpi = coordinatorKpi('guardian', 'GUARDIAN', state, at(161));
    assert.deepEqual([kpi?.ok, kpi?.line.startsWith('goal_room_wait_min ')], [ids.length * 60 <= 600, true]);
    // What GUARDIAN writes after its tick is this number too, and never another one under its name.
    writeGuardianTick(state, at(161).toISOString(), {});
    const said = (JSON.parse(readFileSync(join(state, 'loop-agents/guardian/last-tick.json'), 'utf8')) as { kpiLine: string }).kpiLine;
    assert.ok(said.startsWith(`goal_room_wait_min ${waited} `), said);
    // $6 of spots, $3.5 an hour of fixed servers for ten hours, 50 landings. Nothing landed is not «free».
    assert.deepEqual([usdPerLand(6, 3.5, 10, 50), usdPerLand(6, 3.5, 10, 0), usdPerLand(6, null, 10, 50)], [0.82, null, null]);
    recorder.event('room-wait', { limits: first.goals, kpi: second.kpi });
    return { ok: true };
  },
}];
