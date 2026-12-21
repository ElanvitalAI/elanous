import { consumeScale } from '../../../res-graphs/machine-scale.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { runSpotNode, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export async function scene(root: string) {
  const results: Record<string, string[]> = {};
  for (const id of ['gate', 'room', 'budget', 'cap', 'pending', 'cooldown', 'shard', 'threshold', 'missing']) {
    const stateRoot = join(root, id);
    const calls: string[] = [];
    const stage = id === 'shard' ? 'land' : 'test';
    const w = spotWorld(stateRoot, { monthSpendUsd: id === 'budget' ? 1e6 : 0,
      stageSlots: () => ({ stages: { [stage]: { queueDepth: id === 'room' ? 1 : 3, lane: { roomAll: 1 } } } }) });
    try {
      for (const [key, value] of Object.entries({ max_fixed_gate: id === 'cap' ? 1 : 3, max_fixed_test_shard: 3, cooldown_min: 5, demand_threshold: id === 'threshold' ? 3 : 1 })) {
        if (id === 'missing' && key === 'cooldown_min') continue;
        const r = await setOpsValue({ key: 'machine-lifecycle.yaml#' + key, value, by: 'GUARDIAN', why: 'SimKit capacity' }, { stateRoot });
        if (!r.ok) throw Error(r.error);
      }
      const deps = (): SpotDeps => ({ ...w.deps(), machineScale: {
        stateRoot, world: () => ({ hosts: [{ host: 'sim', roles: ['gate', 'test-shard'], paid: true, paidApproved: true, hq: false,
          health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger', readiness: { verdict: 'ready', failed: [], at: w.now.toISOString() } }] }),
        doors: (name, roles) => ({
          async provision() {
            calls.push('provision ' + roles.join());
            if (id === 'pending' && calls.length === 1) { w.tick(10); await tick(); }
            return name;
          },
          async join() { calls.push('join'); }, async verify() { calls.push('verify'); return true; },
          live() { calls.push('live'); }, withdraw() { calls.push('withdraw'); }, busy: () => false,
          retire() { calls.push('retire'); }, async deleteDevice() {}, async terminate() {}, async reuse() {},
          escalate(reason) { calls.push(reason); },
        }),
      } });
      const tick = async () => { const d = deps(); await runSpotNode('facts', d); await consumeScale(d); };
      await tick();
      if (['budget', 'cap', 'cooldown'].includes(id)) { w.tick(1); await tick(); }
      const rows = readFileSync(join(stateRoot, 'machine-lifecycle/ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const expected = id === 'missing' ? ['missing scale-out bounds'] : ['threshold', 'room'].includes(id) ? [] : id === 'budget' ? ['monthly budget'] : id === 'cap' ? ['fixed VM cap']
        : ['provision ' + (id === 'shard' ? 'test-shard' : 'gate'), 'join', 'verify', 'live'];
      if (JSON.stringify(calls) !== JSON.stringify(expected) || rows[0].outcome !== (expected.includes('live') ? 'scale-out' : 'keep'))
        throw Error(id + ' unexpected lifecycle: ' + JSON.stringify({ calls, rows }));
      if (id === 'pending' && !rows.some(row => row.reason.hold === 'pending')) throw Error('Missing pending claim');
      results[id] = calls;
    } finally { w.restoreEnv(); }
  }
  return results;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MACHINE-LIFECYCLE-SCALE-OUT-PROOF', title: 'Ready room, paid limits and one pending fixed VM',
  async run(ctx) { ctx.recorder.event('machine.scale-out', await scene(ctx.universeRoot)); return { ok: true }; },
}];
