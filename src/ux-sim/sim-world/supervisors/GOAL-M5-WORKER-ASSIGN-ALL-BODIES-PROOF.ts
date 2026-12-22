import { hostname } from 'node:os';
import { join } from 'node:path';
import { fileLeaseStore, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { assignWork, assignmentsNow, fleetDoor, loadAssignPolicy } from '../../../worker/assign.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy, type RegistryFacts } from '../../../worker/profile.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-WORKER-ASSIGN-ALL-BODIES-PROOF',
  title: 'Six worker bodies receive cells through wake and fleet spawn',
  async run(ctx) {
    const policy = loadAssignPolicy();
    const model = policy?.spawnBrains.find(b => b.family === 'codex')?.model;
    if (!policy || !model) return { ok: false, diff: 'Expected the shipped assignment policy and Codex spawn brain' };
    const now = Date.now();
    const host = hostname();
    const row = (id: string, facts: Partial<RegistryFacts>): RegistryFacts => ({
      id, kind: 'pane-agent', actualState: 'idle', updatedAt: new Date(now).toISOString(),
      host, owner: null, parent: null, capabilitiesJson: null, ...facts,
    });
    const registry = [
      row('occupied', { kind: 'inline-agent', capabilitiesJson: JSON.stringify({ cellId: 'OTHER' }) }),
      row('running', { kind: 'elan', actualState: 'working' }),
      row('parked', { kind: 'shell' }),
      row('sub', { kind: 'inline-agent' }),
      row('job', { paneId: 'mission-example' }),
      row('resident', { kind: 'elan' }),
      row('child', { capabilitiesJson: JSON.stringify({ fleet: { driver: 'child-harness' }, model }) }),
    ];
    const census = buildWorkerCensus({ hands: [{ seat: 'HAND', home: '', state: 'idle', host }], discovery: null, registry, now,
      policy: loadWorkerProfilePolicy(), census: loadCensusPolicy() });
    const dir = ctx.universeRoot;
    const registryStore = new WorkerRegistryStore(join(dir, 'workers.sqlite'));
    try {
      const path = join(dir, 'leases.jsonl');
      const leases = fileLeaseStore(path);
      const silenceMin = writerLeaseSilenceMin();
      const delivered = new Map<string, string>();
      const issue = (id: string) => assignWork({
        target: { cell: { id, version: 'sim' } }, door: 'door', via: 'wake', owner: 'DSP',
      }, {
        policy, leases, silenceMin, census: () => census, now: () => now,
        backends: { wake(worker, target) {
          if (!('cell' in target)) throw new Error('Expected a board cell');
          delivered.set(target.cell.id, worker.id);
          return { ok: true, worker: worker.id };
        } },
      });
      const cells = ['A', 'B', 'C', 'D', 'E'];
      for (const cell of cells) await issue(cell);
      const held = await issue('A');
      const extra = await issue('G');
      // TA has no mailbox: assign its cell at spawn through the production fleet door.
      let starts = 0;
      let claimedBeforeSpawn = false;
      const driver: FleetDriver = {
        id: 'ta',
        async spawn() {
          starts++;
          claimedBeforeSpawn = assignmentsNow(leases.read(), now, silenceMin)
            .some(r => r.cell === 'F' && r.assignment?.worker === 'fleet:pending');
          return { ref: 'ta-run', registryId: 'ta-worker', adopt: false };
        },
        async collect() { return {}; },
        async stop() { return 'stopped'; },
      };
      const fleet = createWorkerFleet({ store: registryStore, drivers: [driver],
        door: fleetDoor({ policy, store: leases, silenceMin, now: () => now }),
      });
      const spawn = (owner: string) => fleet.spawn({ target: 'ta', owner, cellId: 'F',
        goal: 'Complete the sixth cell', params: { version: 'sim', host },
      });
      const ta = await spawn('TA-OWNER');
      const duplicate = await spawn('OTHER-OWNER');
      const rows = assignmentsNow(fileLeaseStore(path).read(), now, silenceMin);
      ctx.recorder.event('worker.assignments', { rows, delivered: Object.fromEntries(delivered), held, extra, ta, duplicate, starts, claimedBeforeSpawn });
      const expected = new Map([
        ['HAND', 'hand'], ['sub', 'subagent'], ['job', 'mission'], ['resident', 'elan'], ['child', 'harness-child'],
      ]);
      const valid = rows.length === 6 && delivered.size === cells.length && cells.every(cell => {
        const lease = rows.find(r => r.cell === cell);
        const a = lease?.assignment;
        return a && a.worker === delivered.get(cell) && expected.get(a.worker) === census.assignable.find(w => w.id === a.worker)?.body
          && expected.delete(a.worker)
          && lease?.seat === a.worker.toUpperCase() && a.host === host && a.door === 'door'
          && a.brain === (a.worker === 'child' ? model : null);
      });
      const taRow = rows.find(r => r.cell === 'F');
      const taValid = ta.ok && !duplicate.ok && starts === 1 && claimedBeforeSpawn
        && taRow?.assignment?.worker === 'ta-worker' && taRow.assignment.host === host
        && taRow.assignment.door === 'fleet-spawn' && taRow.seat === 'TA-OWNER'
        && fleet.list().some(w => w.workerId === 'ta-worker' && w.driver === 'ta');
      if (!valid || !taValid || held.ok || held.why !== 'lease-held' || extra.ok || extra.why !== 'no-worker') {
        return { ok: false, reason: 'Expected six distinct body assignments, a pre-spawn claim, and duplicate/exhaustion refusals',
          diff: JSON.stringify({ delivered: Object.fromEntries(delivered), rows, held, extra, ta, duplicate, starts, claimedBeforeSpawn }) };
      }
      return { ok: true };
    } finally {
      registryStore.close();
    }
  },
}];
