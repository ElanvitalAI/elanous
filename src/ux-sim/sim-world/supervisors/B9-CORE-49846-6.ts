import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetYield } from '../../../kit/fleet-conductor/index.js';
import { goalRuns, jointKpi } from '../../../kit/fleet-spot-kpi/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'B9-CORE-49846-6', title: 'Triage harvest records its outcomes without adding yield',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T00:00:00Z'), at = now.toISOString();
    const goal = { id: 'triage', version: 'test', kind: 'implement', world: 'ops', priority: 'P0', title: 'triage', done: '', route: 'goal', why: '', status: 'placed', batch: 'batch', attempts: 0, at, triedHosts: [], triage: [] };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { triage: goal }, batches: { batch: { id: 'batch', host: 'fixture', goals: ['triage'], at, state: 'placed', account: null } }, pregates: {} }));
    const ports = { hosts: () => ['fixture'], readBatch: () => JSON.stringify({ envelopes: [{ id: 'triage', state: 'failed', summary: 'triage failed' }] }) } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    nodeHarvest(d); nodeHarvest(d);
    const batch = readLedger(d).batches.batch!;
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(e => e.kind === 'batch-harvested' && e.batch === 'batch');
    assert.equal(batch.outcomes?.length, 1); assert.equal(events.length, 1);
    assert.equal(events[0].outcomes[0].goal, 'triage'); assert.equal(events[0].goals, undefined);
    const ledger = readLedger(d);
    const summary = fleetYield({ events, batches: ledger.batches, goals: ledger.goals, pregates: [] }, d.policy, now);
    assert.equal(summary.kpi.runs, 0); assert.equal(summary.kpi.goals_to_pr_ratio, null); assert.deepEqual(summary.top_drops, []);
    assert.deepEqual(goalRuns(events, 0), { usable: 0, ended: 0 });
    assert.equal(jointKpi(ctx.universeRoot, +now, join(ctx.universeRoot, 'res')).rows[0]?.harvested, 0);
    ctx.recorder.event('triage-harvest', { outcomes: batch.outcomes?.length, events: events.length });
    return { ok: true };
  },
}];
