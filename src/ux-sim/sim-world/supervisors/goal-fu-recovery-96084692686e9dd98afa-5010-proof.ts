// A no-op refill must not renew an obsolete room measurement. External hosts are faked; placement, refill and DSP read the real ledger.
import { deepStrictEqual, equal } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rig } from '../fleet/spot-edge-conductor.js';
import { nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { readRunTable } from '../../../kit/run-table/index.js';
import { lookAtSeats } from '../../../kit/fleet-conductor/seat-wait.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-96084692686E9DD98AFA-5010-PROOF',
  title: 'Refill publishes measured room when hosts fill',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'loop-agents', 'fleet-conductor');
    const hosts = ['a', 'b', 'c', 'd', 'e'];
    const c = rig(dir, 'G-0', () => false, {
      hosts: () => hosts,
      resourceRoom: ((h: string) => ({ cap: 0, left: 0, slots: 0, why: ['a', 'b', 'c'].includes(h) ? 'batch cap' : 'overloaded' })) as ConductorPorts['resourceRoom'],
    });
    const now = new Date();
    // This is the previous pass, when a had a free place and G-0 had already been tried.
    writeFileSync(join(dir, 'refill.json'), JSON.stringify({ at: new Date(+now - 60_000).toISOString(), run: 'previous', room: { a: 1 }, left: ['G-0'], more: false, tried: [] }));
    const d = c.d(now);
    nodePlace(d);
    const wait = readLedger(d).goals['G-0']!.wait;
    equal(wait?.code, 'host-room');
    equal(wait?.why, '5 server(s) take nothing: 3 batch cap · 2 overloaded');
    equal((await nodeRefill(d, [])).outcome, 'none');
    const table = readRunTable(root, new Date());
    equal(table.seats, 0, 'no-op refill must publish the latest full-host reading');
    equal(table.parts.seats?.late, false);
    const dsp = lookAtSeats(table.waits, table.seats, null, { lateMs: 0, settleMs: 1000, restMs: 3600000, idsMax: 2, repairsMax: 2, windowMs: 3600000, gapMs: 60000 }, new Date());
    equal(dsp?.row.free, 0);
    deepStrictEqual(dsp?.steps, []);
    equal((await nodeRefill(d, [])).outcome, 'none');
    equal(readRunTable(root, new Date()).seats, 0);
    equal(c.launches.length, 0);
    ctx.recorder.event('full-hosts', { wait: wait?.why, seats: table.seats, dspSteps: dsp?.steps.length });
    return { ok: true };
  },
}];
