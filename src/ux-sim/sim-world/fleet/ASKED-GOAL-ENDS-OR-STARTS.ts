// ASKED-GOAL-ENDS-OR-STARTS — an asked goal that a server refuses goes to another one, and the third refusal ends it with its reason.
// After #53851 a refused goal could be offered to the same server at every tick: that server stayed first in the order, so «three servers» was never
// reached and the caller waited without an end. Real: the ask, the ledger row, placement, harvest. Synthetic: the servers and their result files.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { submitAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASKED-GOAL-ENDS-OR-STARTS',
  title: 'A refused goal goes to another server, and the third refusal ends it',
  async run(ctx) {
    const base = 'a'.repeat(40);
    const world = async (name: string, tried: string[] = []) => {
      const dir = join(ctx.universeRoot, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'ask' });
      const sent = await submitAskFleet({ fleet, runId: `run-${name}`, goal: 'Do one thing\n', host: 'pad-1', why: 'explicit fleet', base, seat: 'OP', append: () => {} }); assert.ok(sent.ok);
      const file = join(dir, 'ledger.json'), book = JSON.parse(readFileSync(file, 'utf8')) as { goals: Record<string, { triedHosts: string[] }> };
      for (const g of Object.values(book.goals)) g.triedHosts = tried;
      writeFileSync(file, JSON.stringify(book));
      const asked: string[] = [];
      const deps = (ports: Record<string, unknown>) => ({ dir, runId: 'sim', now: new Date(), policy: loadFleetConductorPolicy(), ports: ports as unknown as ConductorPorts });
      const row = () => Object.values(readLedger({ dir }).goals)[0]!;
      /** One tick over these servers; the ones in `refuses` do not start it. */
      const tick = (hosts: string[], refuses: string[]) => {
        nodePlace(deps({ resolveAskedBase: (commit: string) => ({ ok: true, commit }), seedRepair: () => ({ ok: true, detail: 'seeded' }), hosts: () => hosts, preemptible: (h: string) => h.startsWith('spot'), accountPin: () => ({ account: null, why: 'sim' }),
          launch: (host: string) => { asked.push(host); return refuses.includes(host) ? { ok: false, detail: 'connection refused' } : { ok: true, detail: 'started' }; } }));
        return row().status;
      };
      /** The body was sent, and its server turns it away at the door. */
      const turnedAway = () => { nodeHarvest(deps({ mail: () => true, prView: () => null, readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: row().id, state: 'refused', refusal: 'no-account', summary: 'no account on this server' }] }) })); return row().status; };
      return { tick, turnedAway, asked, row };
    };
    // C1 the first server refused in the tick before, as a launch in the background answers, and it is first in line again, for a body of this goal ended on the other one before: the other one gets it
    const other = await world('other', ['pad-2']); other.tick(['pad-1'], ['pad-1']); other.tick(['pad-1', 'pad-2'], ['pad-1']);
    assert.deepEqual([other.row().status, other.asked], ['placed', ['pad-1', 'pad-2']], JSON.stringify(other.row()));
    // C2 one server is all there is and it refuses: it is asked again, and the third refusal ends it with the reason
    const one = await world('one'); assert.deepEqual([1, 2, 3].map(() => one.tick(['pad-1'], ['pad-1'])), ['verified', 'verified', 'failed']); assert.match(one.row().why, /refused three times \(pad-1, pad-1, pad-1\), the last: connection refused/);
    // C3 a server that takes the body and turns it away at its door counts the same (a full server does not: A-FULL-SERVER-IS-NO-FAILURE)
    const door = await world('door'), said: string[] = [];
    for (const h of ['pad-1', 'pad-2', 'pad-3']) { assert.equal(door.tick([h], []), 'placed'); said.push(door.turnedAway()); }
    assert.deepEqual(said, ['verified', 'verified', 'failed'], door.row().why);
    ctx.recorder.event('asked', { other: other.asked, one: one.asked, door: door.asked });
    return { ok: true };
  },
}];
