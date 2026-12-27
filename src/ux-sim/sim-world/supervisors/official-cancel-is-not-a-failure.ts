// Actual conductor harvest against synthetic mission and GitHub devices.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodeAutopsy, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFFICIAL-CANCEL-IS-NOT-A-FAILURE', title: 'Official cancellations return mission slots without charging failures',
  async run(ctx) {
    const dir = join(ctx.universeRoot!, 'conductor'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-22T23:18:00Z'), at = now.toISOString();
    const ids = ['CANCELLED', 'SILENT', 'LAND-REPAIR-49299', 'LAND-REPAIR-49300'];
    const goals: Ledger['goals'] = {}, batches: Ledger['batches'] = {};
    for (const id of ids) {
      const repair = id.startsWith('LAND-REPAIR');
      goals[id] = { id, kind: repair ? 'land-repair' : 'implement', title: id, version: 'test', world: 'land', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', batch: id, host: 'worker', attempts: 0, at, triedHosts: [] };
      batches[id] = { id, at, host: 'worker', executionPath: 'mission', hostClass: 'local', goalKinds: { [id]: repair ? 'land-repair' : 'implement' }, state: 'placed', goals: [id], account: null, ...(repair ? { repairHeads: { [id]: 'b'.repeat(40) } } : {}) };
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    let reports = 0;
    const ports = { hosts: () => ['worker'], readMission: (_host: string, id: string) => id === 'CANCELLED'
      ? { status: 'cancelled', summary: 'cancelled on worker; unpushed commits on branch fleet/work' }
      : id === 'SILENT' ? { status: 'failed', summary: 'mission ended without a verified final reply' }
      : { status: 'done', summary: `reply\\nCHILD_RESULT ${id} pr=${id.endsWith('49299') ? 49299 : 49300} head=${id.endsWith('49299') ? 'aaaaaaaaaaaa' : 'cccccccccccc'}` },
      prView: () => ({ state: 'OPEN', isDraft: false, head: 'a'.repeat(40) }), brainWorked: () => { reports++; },
    } as unknown as ConductorPorts;
    const d = { dir, now, policy: loadFleetConductorPolicy(), runId: 'sim', ports };
    nodeHarvest(d);
    let l = readLedger(d);
    assert.equal(l.goals.CANCELLED!.status, 'verified', 'cancelled slot returns verified');
    assert.equal(l.goals.CANCELLED!.attempts, 0, 'cancellation does not charge an attempt');
    assert.equal(l.batches.CANCELLED!.outcomes![0]!.class, 'cancelled');
    assert.match(l.batches.CANCELLED!.outcomes![0]!.reason, /cancelled.*worker.*fleet\/work/);
    assert.equal(l.goals.SILENT!.status, 'autopsy');
    assert.equal(l.batches.SILENT!.outcomes![0]!.class, 'agent-fail');
    assert.equal(l.goals['LAND-REPAIR-49299']!.status, 'done');
    assert.notEqual(l.goals['LAND-REPAIR-49300']!.status, 'done');
    assert.equal(reports, 0);
    nodeAutopsy(d); l = readLedger(d);
    // Main cards this unclassified failure without charging an attempt; retain that behavior.
    assert.equal(l.goals.SILENT!.attempts, 0);
    nodeHarvest(d);
    assert.equal(readLedger(d).batches.CANCELLED!.outcomes!.length, 1);
    ctx.recorder.event('official-cancel-checks', { checked: true });
    return { ok: true };
  },
}];
