// ASKED-GOAL-GOES-TO-ANY-SERVER — a goal of `eln harness ask` starts on whichever server has room, spots included.
// On 12-24 five asked goals waited 45 minutes for one server, the one the plan named when they were asked, while 13 servers had room. Then one tick
// could not see that server and all five ended, and the door refused new ones: «no conductor-routable non-preemptible host», for all the others were
// spots. Real: the ask, the ledger row, placement. Synthetic: the servers.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { submitAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASKED-GOAL-GOES-TO-ANY-SERVER',
  title: 'A goal asked for by hand is tied to no server, and one server that is gone does not end it',
  async run(ctx) {
    const base = 'a'.repeat(40);
    const world = async (name: string) => {
      const dir = join(ctx.universeRoot, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'ask' });
      const sent = await submitAskFleet({ fleet, runId: `run-${name}`, goal: 'Do one thing\n', host: 'pad-1', why: 'explicit fleet', base, seat: 'OP', append: () => {} }); assert.ok(sent.ok);
      const started: string[] = [];
      const tick = (hosts: string[], refuses: string[] = []) => {
        const ports = { resolveAskedBase: (commit: string) => ({ ok: true, commit }), seedRepair: () => ({ ok: true, detail: 'seeded' }), hosts: () => hosts, preemptible: (h: string) => h.startsWith('spot'), accountPin: () => ({ account: null, why: 'sim' }),
          launch: (host: string, _b: string, goals: readonly { base?: string }[]) => { if (refuses.includes(host)) return { ok: false, detail: 'connection refused' }; started.push(`${host} ${goals[0]?.base === base}`); return { ok: true, detail: 'started' }; } } as unknown as ConductorPorts;
        nodePlace({ dir, runId: 'sim', now: new Date(), policy: loadFleetConductorPolicy(), ports });
        return Object.values(readLedger({ dir }).goals)[0]!.status;
      };
      return { tick, started, row: () => JSON.stringify(Object.values(readLedger({ dir }).goals)[0]) };
    };
    // C1 the named server is full or gone and a spot has room: the goal starts there, from the commit it was asked for
    const spot = await world('spot'); assert.deepEqual([spot.tick(['spot-1']), spot.started], ['placed', ['spot-1 true']], spot.row());
    const other = await world('other'); assert.deepEqual([other.tick(['pad-2']), other.started], ['placed', ['pad-2 true']]);
    // C2 a tick that sees no server leaves it in the line, and the next tick starts it
    const gone = await world('gone'); assert.equal(gone.tick([]), 'verified'); assert.equal(gone.tick(['pad-1']), 'placed');
    // C3 a server that refuses the launch: the next one takes it
    const next = await world('next'); assert.equal(next.tick(['pad-1'], ['pad-1']), 'verified'); assert.equal(next.tick(['pad-2']), 'placed');
    // E1 three that refuse: it ends, for then the goal itself is the likely cause
    const bad = await world('bad'); assert.deepEqual(['pad-1', 'pad-2', 'spot-3'].map(h => bad.tick([h], [h])), ['verified', 'verified', 'failed']);
    ctx.recorder.event('asked', { spot: spot.started, other: other.started, gone: gone.started, next: next.started });
    return { ok: true };
  },
}];
