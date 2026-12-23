// UNION-READS-THE-LOAD-OF-NOW — 12-23 17:52: the ledger said load 9.5 on an 8-core spot, seven minutes old. The spot had been idle for
// minutes (0.3). The union was refused because one slice named that spot. An old load is read once more before it refuses a host, and
// a name in a slice is a wish: when that server cannot take the member, the captain chooses among the ready ones and starts.
import { join } from 'node:path';
import { liveUnionImplementation } from '../../../kit/elan-organ/union-impl-live.js';
import type { LiveUnit } from '../../../kit/elan-organ/live.js';
import { unionImplPolicy } from '../../../kit/elan-organ/union-impl.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { batchRemoteRoom } from '../../../worker/fleet-batch-remote.js';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T08:58:00Z'), MIN = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNION-READS-THE-LOAD-OF-NOW',
  title: 'An old high load is read again before it refuses a server, and a union starts on the servers that are ready',
  async run({ universeRoot: root }) {
    const batch = loadFleetBatchPolicy(), policy = unionImplPolicy();
    // A reading is kept for three minutes in the process, so each run names its own servers.
    /** What the room says of one server whose ledger load is `load`, `age` minutes old, while the server itself answers `real`. */
    const ask = (name: string, load: number, age: number, real: number | null) => {
      const host = `${name}-${Bun.hash(root).toString(36)}`, now = new Date(T0), ledgerPath = join(root, `${host}.jsonl`), asked: string[] = [];
      recordWorldEvents([{ event: 'world-actor', at: now.toISOString(), by: 'loop:guardian', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES',
        meta: { roles: ['hand'], health: 'healthy', ncpu: 8, load1: load, memAvailGb: 32, factsAt: new Date(T0 - age * MIN).toISOString() } } }], ledgerPath);
      const room = batchRemoteRoom('captain', batch, { facts: resourceFacts({ ledgerPath, policyFile: join(root, 'none.json'), now }), stateRoot: root, now,
        measure: name => { asked.push(name); if (real === null) throw Error('no answer'); return { load1: real, ncpu: 8, memAvailGb: 32 }; } });
      return [(room.slots[host] ?? 0) > 0, asked.length];
    };
    const load = { oldHigh: ask('idle-now', 9.5, 7, 0.3), freshHigh: ask('busy-now', 9.5, 1, 0.3), unread: ask('no-answer', 9.5, 7, null), stillHigh: ask('busy-still', 9.5, 7, 9.5), low: ask('free', 0.3, 7, 9.5) };

    const units: LiveUnit[] = [{ id: 'look', role: 'research', goal: 'look' }, ...['beta', 'gamma', 'delta'].map((host, i) => ({ id: `make-${i}`, role: 'make', goal: `make-${i}`, host }) as LiveUnit),
      { id: 'check', role: 'verify', goal: 'check' }, { id: 'read', role: 'review', goal: 'read' }];
    const all = { alpha: 8, beta: 8, gamma: 8, delta: 8 }, { gamma: _gamma, ...without } = all;
    /** What the runner is given once the servers are chosen, and where the paper put each making member. */
    const union = async (name: string, slots: Readonly<Record<string, number>>) => {
      const plan = () => ({ policy, hosts: Object.keys(slots), slots, skipped: ['gamma: load per core at or above 1'] });
      const paper = await liveUnionImplementation(join(root, name), 'fixture-cell', 'A small change', root, { units, dryRun: true }, plan) as unknown as { ok: boolean; moved?: string; placement: { role: string; host: string | null }[] };
      let begun = false;
      const begin = { share: () => 0, branch: 'sim', ports: {}, runnerPorts: { get git() { begun = true; throw Error('begun'); } } } as unknown as Parameters<typeof liveUnionImplementation>[6];
      await liveUnionImplementation(join(root, name), 'fixture-cell', 'A small change', root, { units }, plan, begin).catch(() => {});
      return [begun, paper.ok, paper.moved ?? null, paper.placement.filter(p => p.role === 'make').map(p => p.host !== null && p.host in slots), new Set(paper.placement.filter(p => p.role === 'make').map(p => p.host)).size];
    };
    const got = { ...load, wished: await union('wished', all), chosen: await union('chosen', without) };
    const want = { oldHigh: [true, 1], freshHigh: [false, 0], unread: [false, 1], stillHigh: [false, 1], low: [true, 0],
      wished: [true, true, null, [true, true, true], 3], chosen: [true, true, 'make-1 asks for gamma: load per core at or above 1', [true, true, true], 2] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : simWorldFailure('an old load refused an idle server, or a union did not start on the ready ones', JSON.stringify({ got, want }));
  },
}];
