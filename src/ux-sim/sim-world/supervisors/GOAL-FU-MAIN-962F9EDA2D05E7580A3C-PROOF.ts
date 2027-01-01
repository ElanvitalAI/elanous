import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { admittedWorkers } from '../fleet/admitted-workers.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-962F9EDA2D05E7580A3C-PROOF',
  title: 'Retry a lost capsule with its file pin and harvest its open PR',
  async run(ctx) {
    const id = 'FU-MAIN-962F9EDA2D05E7580A3C';
    const { d } = world(ctx, 'lost-capsule', { goals: 1, readBatch: () => ({ unreachable: 'silent' }) });
    const goal = readLedger(d).goals['CELL-0']!;
    writeJsonAtomic(join(d.dir, 'ledger.json'), { goals: { [id]: {
      ...goal, id, files: ['src/kit/failure-inbox/index.ts'],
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
    assert.deepEqual(pins, [['FU-MAIN-962F9EDA2D05E7580A3C', ['src/kit/failure-inbox/index.ts']]]);
    ctx.recorder.event('retry-pinned', { pins });

    const result = { plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done',
      summary: `CHILD_RESULT ${id} pr=1250 head=aaaaaaaaaaaa expect=green` }] };
    const harvest = nodeHarvest({ ...retry, ports: { ...retry.ports, readBatch: () => JSON.stringify(result),
      prView: () => ({ state: 'OPEN', head: 'aaaaaaaaaaaa', isDraft: true }) } });
    assert.deepEqual(harvest.queued, [1250]);
    assert.equal(readLedger(d).goals[id]?.pr, 1250);
    ctx.recorder.event('open-pr-harvested', { queued: harvest.queued, pr: readLedger(d).goals[id]?.pr });
    return { ok: true };
  },
}];
