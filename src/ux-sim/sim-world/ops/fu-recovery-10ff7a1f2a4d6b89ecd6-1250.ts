import assert from 'node:assert/strict';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { admittedWorkers } from '../fleet/admitted-workers.js';
import { world } from '../supervisors/goal-fleet-host-multi-batch-proof.js';
import { join } from 'node:path';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { failures, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-10FF7A1F2A4D6B89ECD6-1250',
  title: 'Route failed hand tabs to RUN-DOCTOR once per episode',
  async run(ctx) {
    const { universeRoot: root, recorder } = ctx;
    const now = new Date();
    const cells: string[] = [];
    for (const offset of [0, 1]) {
      const census = buildWorkerCensus({
        hands: [], discovery: null, policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: +now,
        registry: [{ id: 'tab-7', kind: 'agent', host: 'sim-host', owner: 'SIM', parent: null,
          actualState: 'failed', updatedAt: now.toISOString(), capabilitiesJson: '{"fleet":{"driver":"hand"}}' }],
      });
      runBodyCaptains({ stateRoot: root, now, census });
      await sweepFailures(root, +now + offset, {
        brain: async () => 'P0 surgery STRUCTURAL', register: (_, cell) => { cells.push(cell.id); },
      });
    }
    const rows = failures(root);
    assert.equal(rows.length, 1);
    const row = rows[0]!;
    assert.equal(row.line, 'Body hand-tab: failed');
    assert.equal(row.ref, 'worker:tab-7');
    assert.equal(row.owner, 'RUN-DOCTOR');
    assert.equal(row.status, 'routed');
    assert.equal(row.count, 1);
    assert.equal(row.cell, undefined);
    assert.deepEqual(cells, []);
    const store = openMsgStore(join(root, 'msg/messages.db'));
    try {
      const request = store.findByProvenanceKey('failure:' + row.id + ':LOOP-OWNER:RUN-DOCTOR');
      assert.equal(request?.to, 'RUN-DOCTOR');
      assert.equal(request?.from, 'RECOVERY');
    } finally { store.close(); }
    recorder.event('hand-tab-owner', { ref: row.ref, owner: row.owner, cells });
    // The original cell already exists. Its retry must retain the file pin and track the open PR.
    const id = 'FU-RECOVERY-10FF7A1F2A4D6B89ECD6-1250';
    const { d } = world(ctx, 'existing-repair', { goals: 1, readBatch: () => ({ unreachable: 'silent' }) });
    const goal = readLedger(d).goals['CELL-0']!;
    writeJsonAtomic(join(d.dir, 'ledger.json'), { goals: { [id]: {
      ...goal, id, version: '0.4.24', title: 'Body hand-tab: failed', files: ['src/kit/failure-inbox/index.ts'],
    } }, batches: {}, pregates: {} });
    assert.equal(nodePlace(d).outcome, 'placed');
    for (let i = 0; i < d.policy.placement.unreachableTicks; i++) {
      nodeHarvest({ ...d, now: new Date(+d.now + (d.policy.placement.bodyLease.oldBuildMin + i) * 60_000) });
    }
    assert.equal(readLedger(d).goals[id]?.status, 'verified');
    const retry = { ...d, runId: 'retry', ports: { ...d.ports, hosts: admittedWorkers(['replacement']) } };
    const pins: unknown[] = [];
    assert.equal(nodePlace({ ...retry, ports: { ...retry.ports, launch(_host, _batch, goals) {
      pins.push(...goals.map(g => [g.id, g.files]));
      return { ok: true, detail: 'accepted' };
    } } }).outcome, 'placed');
    assert.deepEqual(pins, [[id, ['src/kit/failure-inbox/index.ts']]]);
    const result = { plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done',
      summary: `CHILD_RESULT ${id} pr=1250 head=aaaaaaaaaaaa expect=green` }] };
    const harvest = nodeHarvest({ ...retry, ports: { ...retry.ports, readBatch: () => JSON.stringify(result),
      prView: () => ({ state: 'OPEN', head: 'aaaaaaaaaaaa', isDraft: true }) } });
    assert.deepEqual(harvest.queued, [1250]);
    assert.equal(readLedger(d).goals[id]?.pr, 1250);
    recorder.event('existing-repair', { pins, queued: harvest.queued });
    return { ok: true };
  },
}];
