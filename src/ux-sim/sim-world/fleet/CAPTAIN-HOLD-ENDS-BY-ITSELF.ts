// CAPTAIN-HOLD-ENDS-BY-ITSELF — goals a captain keeps come back to the conductor's line when their time is over.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { goal } from './fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-24T02:00:00Z'), MIN = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPTAIN-HOLD-ENDS-BY-ITSELF', title: 'A goal a captain keeps past its time is placed by the conductor again, and one within its time is not',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const held = (id: string, minutes: number, status = 'carded') => ({ ...goal(id, 'verified'), status, why: 'a captain has it', captainHold: { was: 'the check is red', wasStatus: 'verified', captain: 'one', until: new Date(T0 + minutes * MIN).toISOString() } });
    // DONE ended while it was kept: the mark goes, the goal is not opened again.
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { SHORT: held('SHORT', 10), LONG: held('LONG', 60), DONE: held('DONE', 3, 'done') }, batches: {}, pregates: {} }));
    let now = T0; const placed: string[] = [];
    const ports: Partial<ConductorPorts> = {
      clock: () => now, hosts: (_p, r) => (r ? r.candidates.map(c => c.host) : ['desk']), market: () => 'local' as never,
      resourceRoom: (_h, _n, _b, bodies) => ({ cap: 4, left: Math.max(0, 4 - (bodies?.length ?? 0)), slots: 4 }),
      batchHost: h => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(now).toISOString() }),
      sandbox: () => true, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }), throughput: () => ({ lands: null, target: null }),
      boards: () => [], mail: () => true, brain: async () => 'brief', readBatch: () => null, endedBatches: async () => [],
      launch: (_h, _b, goals) => { placed.push(...goals.map(g => g.id)); return { ok: true, detail: 'started' }; },
    };
    const round = async () => { await nodeRefill({ dir, now: new Date(now), liveNow: () => new Date(now), runId: `sim-${now}`, policy: loadFleetConductorPolicy(), ports: ports as ConductorPorts } satisfies ConductorDeps); };
    try {
      now = T0 + 5 * MIN; await round(); assert.deepEqual(placed, [], 'both are within their time');
      assert.equal(readLedger({ dir } as ConductorDeps).goals.DONE!.captainHold, undefined, 'the mark of a goal that ended is gone, or every look would be a pass');
      now = T0 + 11 * MIN; await round(); assert.deepEqual(placed, ['SHORT'], 'the one past its time runs, the other does not');
      const l = readLedger({ dir } as ConductorDeps);
      assert.equal(l.goals.SHORT!.captainHold, undefined); assert.equal(l.goals.SHORT!.why, 'the check is red'); assert.equal(l.goals.LONG!.status, 'carded'); assert.equal(l.goals.DONE!.status, 'done');
      const told = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(x => x.includes('captain-hold-ended'));
      assert.equal(told.length, 1); assert.deepEqual(JSON.parse(told[0]!).goals, ['SHORT']);
      ctx.recorder.event('captain.hold', { placed }); return { ok: true as const };
    } catch (error) { return { ok: false as const, reason: 'a goal stayed with the captain past its time, or left it too early', diff: String(error instanceof Error ? error.stack : error).replace(/\s+/gu, ' ').slice(0, 1500) }; }
  },
}];
