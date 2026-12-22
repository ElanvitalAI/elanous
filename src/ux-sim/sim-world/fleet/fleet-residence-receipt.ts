// RESIDENCE-CONTRACT: every finished body names its home, from the shipped batch to the conductor's ledger.
// Real: runFleetBatch, the worker fleet and its registry, nodeHarvest and the ledger file. Synthetic: the bodies and the SSH read.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import type { ResidenceReceipt } from '../../../worker/residence.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-12-22T03:00:00.000Z', RESIDENT: ResidenceReceipt = { kind: 'resident', id: 'residence:host-a', build: 'build-a' };

/** `eln fleet batch` of one driver family: two goals, their envelopes. */
async function batch(kind: 'subagent' | 'child-harness' | 'hand', home?: ResidenceReceipt) {
  const store = new WorkerRegistryStore(':memory:'); let n = 0;
  const driver: FleetDriver = { id: kind,
    async spawn(_input, _policy, emit) { const ref = `${kind}-${++n}`; emit({ kind: 'result', ok: true, summary: `CHILD_RESULT ${ref} pr=${n}` }); return { ref, registryId: `capsule:${ref}` } as Awaited<ReturnType<FleetDriver['spawn']>>; },
    collect: async () => ({}), stop: async () => 'stopped', cleanup: async () => ({ salvaged: [], removed: [], left: [] }), ...(home ? { residence: () => home } : {}) };
  try {
    return (await runFleetBatch({ goals: [1, 2].map(i => ({ id: `${home ? home.kind : kind}-${i}`, goal: `Goal ${i}`, files: [`${i}.txt`] })), kind, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) })).envelopes;
  } finally { store.close(); }
}

/** HQ reads that batch's output over SSH and harvests it. */
function harvest(root: string, envelopes: readonly { readonly id: string }[]) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'), ids = envelopes.map(e => e.id); mkdirSync(dir, { recursive: true });
  const ledger: Ledger = { pregates: {}, batches: { b: { id: 'b', host: 'host-a', goals: ids, at, state: 'placed', account: null, executionPath: 'subagent', hostClass: 'spot' } },
    goals: Object.fromEntries(ids.map(id => [id, { id, version: '0.4.24', priority: 'P0', title: id, kind: 'implement', world: 'fleet', done: 'Open a PR', route: 'goal', why: 'synthetic', at, status: 'placed', batch: 'b', attempts: 0, triedHosts: [] } satisfies GoalRow])) };
  const d: ConductorDeps = { dir, now: new Date('2026-12-22T03:10:00.000Z'), policy: loadFleetConductorPolicy(), runId: 'residence-receipt',
    ports: { hosts: () => ['host-a'], readBatch: () => JSON.stringify({ envelopes }), prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [], launch: () => { throw Error('Unexpected placement'); } } as unknown as ConductorPorts };
  writeFileSync(ledgerPath(d), JSON.stringify(ledger));
  nodeHarvest(d);
  return Object.fromEntries((readLedger(d).batches.b!.outcomes ?? []).map(o => [o.goal, o.residence]));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-RESIDENCE-RECEIPT', title: 'A subagent of a batch, of a resident process, a child harness and a hand tab are told apart in the fleet ledger',
  async run(ctx) {
    const envelopes = [...await batch('subagent'), ...await batch('subagent', RESIDENT), ...await batch('child-harness'), ...await batch('hand')];
    const rows = harvest(ctx.universeRoot, envelopes), kinds = Object.fromEntries(Object.entries(rows).map(([goal, home]) => [goal, home?.kind]));
    const shared = (kind: string) => rows[`${kind}-1`]?.id === rows[`${kind}-2`]?.id;
    const got = { kinds, sharedProcess: { subagent: shared('subagent'), resident: shared('resident'), 'child-harness': shared('child-harness') }, build: rows['resident-1']?.build };
    const want = { kinds: { 'subagent-1': 'batch', 'subagent-2': 'batch', 'resident-1': 'resident', 'resident-2': 'resident', 'child-harness-1': 'child-harness', 'child-harness-2': 'child-harness', 'hand-1': 'hand-tab', 'hand-2': 'hand-tab' },
      sharedProcess: { subagent: true, resident: true, 'child-harness': false }, build: 'build-a' };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify({ got, want }) };
  },
}, {
  id: 'FLEET-RESIDENCE-UNKNOWN-HOME', title: 'An older host names no home and a broken one names nonsense: the ledger keeps the outcome and invents no home',
  async run(ctx) {
    const e = (id: string, residence?: unknown) => ({ id, state: 'done', summary: `CHILD_RESULT ${id} pr=9`, ...(residence === undefined ? {} : { residence }) });
    const rows = harvest(ctx.universeRoot, [e('old'), e('bad-kind', { kind: 'cloud', id: 'x' }), e('no-id', { kind: 'resident', id: '' }), e('text', 'resident')]);
    const got = { goals: Object.keys(rows).sort(), homes: Object.values(rows).filter(Boolean).length };
    return JSON.stringify(got) === JSON.stringify({ goals: ['bad-kind', 'no-id', 'old', 'text'], homes: 0 }) ? { ok: true } : { ok: false, diff: JSON.stringify(got) };
  },
}];
