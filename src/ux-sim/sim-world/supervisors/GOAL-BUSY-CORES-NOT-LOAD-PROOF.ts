// BUSY-CORES-NOT-LOAD — 12-22 20:02: two 8-core workers read load 11.0 and 6.1 while 2.7 and 2.9 cores were in use. Placement left both
// out as overloaded and placed nothing.
// Real: the probe's parsing, the host row writer, the world fold, the facts, the busy verdict, the knob's range. Stand-in: ssh's answer and the clock.
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import type { spawnSync } from 'node:child_process';
import { hostFactsEvents, probeHost } from '../../../guardian-agent/hosts.js';
import { checkKnobWrite } from '../../../kit/resource-facts/cap-knobs.js';
import { busyWhy, loadCapacityPolicy, rankHostsByCapacity } from '../../../kit/resource-facts/capacity.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { tryHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import type { WorldActorEvent } from '../../../resource-ledger/world-ledger-events.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

const start = Date.parse('2026-12-22T11:00:00.000Z'), HZ = 100, CORES = 8;   // not-policy: fixture
interface Reading { sec: number; used: number; load: number; gb?: number; ticks?: boolean; reboot?: boolean; down?: boolean }

/** The probes of one host in turn: `used` = cores in use (disk waits included) since the one before. */
function host(readings: readonly Reading[], on: boolean) {
  const policy = loadCapacityPolicy(), events: WorldActorEvent[] = [{ event: 'world-actor', at: new Date(start - 1_000).toISOString(), by: 'sim',   // not-policy: fixture
    actor: { id: 'host:worker', kind: 'host', mode: 'owner', host: 'worker', registered: true, meta: { roles: ['gate'], ...(on ? { capacity: { cpu_by_use: 1 } } : {}) } } } as WorldActorEvent];
  let total = 1_000_000, idle = 900_000, sec = 0, now = new Date(start);   // not-policy: fixture
  for (const r of readings) {
    const span = (r.sec - sec) * CORES * HZ; sec = r.sec; now = new Date(start + sec * 1_000);   // not-policy: seconds to ms
    if (r.reboot) { total = 5_000; idle = 4_000; } else { total += span; idle += span * (1 - r.used / CORES); }   // not-policy: fixture
    const stdout = `${CORES}\n${r.load} 9.00 9.00 3/900 77\n${(r.gb ?? 49) * 2 ** 20}\n${200 * 2 ** 20}\n${r.ticks === false ? '' : `${total} ${Math.round(idle)}\n`}`;   // not-policy: fixture
    const probe = probeHost('worker', { ssh: (() => (r.down ? { status: 255, stdout: '', stderr: 'ssh: connect to host worker port 22: Operation timed out' } : { status: 0, stdout, stderr: '' })) as unknown as typeof spawnSync, tailnetPresence: () => 'online' });
    const stamped = { ...probe, paid: false, ...(probe.cpuTicks ? { cpuTicks: { ...probe.cpuTicks, at: now.toISOString() } } : {}) };
    events.push(...hostFactsEvents([stamped], [...foldWorld(events, now).actors], {}, now, 'loop:guardian/lease', undefined, false, policy));
  }
  const fact = resolveFacts({ actors: [...foldWorld(events, now).actors], now, policy: null, ledger: null, hqHost: null }).hosts.find(h => h.host === 'worker')!;
  return { load1: fact.load1, average: fact.loadAverage ?? null, busy: busyWhy(fact, policy), room: rankHostsByCapacity([fact], policy, +now).skipped.length === 0 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BUSY-CORES-NOT-LOAD-PROOF',
  title: 'A host whose load is high while its cores are free takes work, one host at a time',
  async run(ctx) {
    const waiting = [{ sec: 0, used: 2.7, load: 11 }, { sec: 120, used: 2.7, load: 11 }];   // not-policy: 12-22 20:02
    const off = host(waiting, false), on = host(waiting, true);
    ctx.recorder.event('waiting', { off, on });
    // C1 switched off = exactly as before · C2 switched on = the cores in use, and the load average stays readable
    deepStrictEqual([off.load1, off.busy], [11, 'free cores -3.0 < 4']);
    deepStrictEqual(on, { load1: 2.7, average: 11, busy: null, room: true });
    // E1 cores that wait for the disk are in use: a low load does not make the host free
    const disk = host([{ sec: 0, used: 6.5, load: 3 }, { sec: 120, used: 6.5, load: 3 }], true);   // not-policy: fixture
    equal(disk.busy, 'free cores 1.5 < 4');
    // E2 the RAM line does not move
    ok(host([{ sec: 0, used: 1, load: 11 }, { sec: 120, used: 1, load: 11, gb: 7 }], true).busy!.startsWith('free RAM 7 GB'));   // not-policy: fixture
    // E3 no usable reading = the load average: the first probe, a reboot, a host without the counters, a gap longer than a fact lives
    const unread = [
      [{ sec: 0, used: 1, load: 11 }], [...waiting, { sec: 240, used: 1, load: 11, reboot: true }],   // not-policy: fixture
      [...waiting, { sec: 240, used: 1, load: 11, ticks: false }], [{ sec: 0, used: 1, load: 11 }, { sec: 3_600, used: 1, load: 11 }],   // not-policy: fixture
    ].map(r => host(r, true).load1);
    deepStrictEqual(unread, [11, 11, 11, 11]);
    // E4 probes a few seconds apart have no answer of their own (the load average), and the next full span is measured from it
    const close = host([...waiting, { sec: 125, used: 8, load: 11 }], true).load1;   // not-policy: fixture
    const after = host([...waiting, { sec: 125, used: 8, load: 11 }, { sec: 170, used: 8, load: 11 }], true).load1;   // not-policy: fixture
    deepStrictEqual([close, after], [11, 8]);
    // E6 a probe nobody answered clears the use from before: it is not carried under a new stamp
    const dark = host([...waiting, { sec: 240, used: 1, load: 11, down: true }], true).load1;   // not-policy: fixture
    equal(dark, 11);
    // E5 the switch is 0 or 1
    const write = (v: number) => checkKnobWrite('cpu_by_use', v, tryHostTagSchema()!, []).error;
    deepStrictEqual([write(1), write(0)], [null, null]); ok(write(0.5)); ok(write(2));   // not-policy: fixture
    ctx.recorder.event('edges', { disk, unread, close, after, dark });
    return { ok: true };
  },
}];
