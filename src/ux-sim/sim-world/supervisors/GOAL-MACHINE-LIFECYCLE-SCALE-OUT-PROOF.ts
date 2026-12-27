import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { freeName, consumeScale } from '../../../res-graphs/machine-scale.js';
import { healing } from '../../../res-graphs/supply-value.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { runSpotNode, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export function justifyExpansion(d: SpotDeps, root: string, workKind: string) {
  const offer = [...d.policy.offers, ...d.policy.replaceOffers].find(o => o.market === 'on-demand' && o.imageFamily)!;
  const host = freeName(offer.provider, new Set());
  recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at: d.now.toISOString(),
    actor: { kind: 'vm', id: 'vm:' + host, host, mode: 'owner', meta: { justification: {
      workKind, spotUnfitReason: 'non-resumable writer', majorReason: 'local repair', reviewDate: '2026-12-16',
    } } } }], resourceLedgerPath(root));
}

export async function scene(root: string) {
  const results: Record<string, string[]> = {};
  const failures: string[] = [];
  for (const id of ['gate', 'room', 'budget', 'cap', 'pending', 'cooldown', 'shard', 'threshold', 'missing', 'off', 'five', 'four', 'local-missing', 'local-zero', 'local-spare', 'recheck-queue', 'recheck-budget']) {
    const stateRoot = join(root, id);
    const calls: string[] = [];
    const stage = id === 'shard' ? 'land' : 'test';
    let queueDepth = id === 'room' ? 1 : ['local-missing', 'local-zero', 'local-spare'].includes(id) ? 1 : 3;
    const localRoom = id === 'local-missing' ? undefined : id === 'local-spare' ? 2 : 0;
    const roomAll = ['local-missing', 'local-zero', 'local-spare', 'recheck-queue', 'recheck-budget'].includes(id) ? 0 : 1;
    const w = spotWorld(stateRoot, { monthSpendUsd: id === 'budget' ? 1e6 : 0,
      stageSlots: () => ({ stages: { [stage]: { queueDepth, localRoom, ...(id === 'local-missing' ? { localUnknown: true as const } : {}), lane: { roomAll } } } }) });
    try {
      for (const [key, value] of Object.entries({ buy_fixed: id === 'off' ? 0 : 1, max_fixed_gate: id === 'cap' ? 1 : 3, max_fixed_test_shard: 3, max_fixed: 5, cooldown_min: 5, demand_threshold: id === 'threshold' ? 3 : 1 })) {
        if (id === 'missing' && key === 'cooldown_min') continue;
        const r = await setOpsValue({ key: 'machine-lifecycle.yaml#' + key, value, by: 'GUARDIAN', why: 'SimKit capacity' }, { stateRoot });
        if (!r.ok) throw Error(r.error);
      }
      healing(stateRoot, 'recovering', 'capability-restore', new Date(+w.now + 7200000));
      const deps = (): SpotDeps => ({ ...w.deps(), machineScale: {
        stateRoot, world: () => ({ hosts: [{ host: 'recovering', roles: ['gate', 'test-shard'], paid: false, paidApproved: false,
          hq: false, health: 'unhealthy', priority: 1, ncpu: null, note: null, source: 'ledger',
          readiness: { verdict: 'not-ready', failed: ['base'], at: w.now.toISOString() } }, ...Array.from({ length: id === 'five' ? 4 : id === 'four' ? 3 : 0 }, (_, i) => ({ host: 'other' + i, roles: ['hand' as const], paid: true, paidApproved: true, hq: false,
          health: 'healthy' as const, priority: 1, ncpu: null, note: null, source: 'ledger' as const })), { host: 'sim', roles: ['gate', 'test-shard'], paid: true, paidApproved: true, hq: false,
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
      justifyExpansion(deps(), stateRoot, stage);
      const tick = async () => {
        const d = deps();
        await runSpotNode('facts', d);
        if (id === 'recheck-queue') queueDepth = 0;
        if (id === 'recheck-budget') {
          const samples = join(d.root, 'vm-roster/samples.jsonl');
          mkdirSync(dirname(samples), { recursive: true });
          writeFileSync(samples, JSON.stringify({ ts: w.now.toISOString(), hourlyUsd: 6_000_000 }) + '\n');
        }
        await consumeScale(d);
      };
      await tick();
      if (['budget', 'cap', 'cooldown'].includes(id)) { w.tick(1); await tick(); }
      const rows = readFileSync(join(stateRoot, 'machine-lifecycle/ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const expected = id === 'off' ? ['buying a fixed machine is off'] : id === 'missing' ? ['missing scale-out bounds']
        : ['threshold', 'room', 'local-missing', 'local-spare', 'recheck-queue'].includes(id) ? []
        : ['budget', 'recheck-budget'].includes(id) ? ['monthly budget'] : ['cap', 'five'].includes(id) ? ['fixed VM cap']
        : id === 'four' ? ['Fixed VM limit']
        : ['provision ' + (id === 'shard' ? 'test-shard' : 'gate'), 'join', 'verify', 'live'];
      if (JSON.stringify(calls) !== JSON.stringify(expected) || rows[0].outcome !== (expected.includes('live') ? 'scale-out' : 'keep'))
        failures.push(id + ' unexpected lifecycle: ' + JSON.stringify({ calls, rows }));
      if (id === 'pending' && !rows.some(row => row.reason.hold === 'pending')) throw Error('Missing pending claim');
      results[id] = calls;
    } finally { w.restoreEnv(); }
  }
  if (failures.length) throw Error(failures.join('\n'));
  return results;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MACHINE-LIFECYCLE-SCALE-OUT-PROOF', title: 'Ready room, paid limits and one pending fixed VM',
  async run(ctx) { ctx.recorder.event('machine.scale-out', await scene(ctx.universeRoot)); return { ok: true }; },
}];
