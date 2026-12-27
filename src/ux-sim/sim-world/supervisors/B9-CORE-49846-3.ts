import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeCheckpoint, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goalRuns, jointKpi } from '../../../kit/fleet-spot-kpi/index.js';
import { parseSpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'B9-CORE-49846-3', title: 'Interrupted checkpoint writes each lost outcome once',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T00:00:00Z'), at = new Date(+now - 60_000).toISOString();
    const goal = { id: 'CELL', version: 'test', kind: 'implement', world: 'ops', priority: 'P0', title: 'cell', done: '', route: 'goal', why: '', status: 'placed', batch: 'batch', host: 'fixture', attempts: 0, at, triedHosts: [] };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { CELL: goal }, batches: { batch: { id: 'batch', host: 'fixture', goals: ['CELL'], at, state: 'placed', account: null, executionPath: 'mission', missionId: 'mission' } }, pregates: {} }));
    const checkpoint = parseSpotCheckpointPolicy(Bun.YAML.parse(readFileSync('graphs/policies/spot-checkpoint.yaml', 'utf8'))).policy!;
    const ports = { hosts: () => ['fixture'], fetchCheckpoints: () => ({ ok: true, refs: [] }), drain: () => ({ signal: 'interrupt', time: now.toISOString(), at: +now }), cancelMission: () => true } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), checkpoint, ports };
    nodeCheckpoint(d, 'fixture'); nodeCheckpoint(d, 'fixture');
    const batch = readLedger(d).batches.batch!;
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(e => e.kind === 'batch-harvested' && e.batch === 'batch');
    assert.equal(batch.state, 'lost'); assert.equal(batch.outcomes?.[0]?.class, 'lost'); assert.equal(events.length, 1);
    assert.equal(events[0].goals, 1); assert.equal(events[0].usablePrs, 0); assert.equal(events[0].interrupted, true);
    assert.deepEqual(goalRuns(events, 1), { usable: 0, ended: 1 });
    const row = jointKpi(ctx.universeRoot, +now, join(ctx.universeRoot, 'res')).rows[0];
    assert.equal(row?.usablePrGoals, 0); assert.equal(row?.endedGoals, 1); assert.equal(row?.usablePrRatio, 0);
    const triageRoot = join(ctx.universeRoot, 'triage'), triageDir = join(triageRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(triageDir, { recursive: true });
    writeFileSync(join(triageDir, 'ledger.json'), JSON.stringify({ goals: { TRIAGE: { ...goal, id: 'TRIAGE', triage: [] } }, batches: { batch: { id: 'batch', host: 'fixture', goals: ['TRIAGE'], at, state: 'placed', account: null, executionPath: 'mission', missionId: 'mission' } }, pregates: {} }));
    const dTriage = { dir: triageDir, now, runId: 'sim', policy: loadFleetConductorPolicy(), checkpoint, ports };
    nodeCheckpoint(dTriage, 'fixture'); nodeCheckpoint(dTriage, 'fixture');
    const triageBatch = readLedger(dTriage).batches.batch!;
    const triageEvents = readFileSync(join(triageDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(e => e.kind === 'batch-harvested' && e.batch === 'batch');
    assert.equal(triageBatch.state, 'lost'); assert.equal(triageBatch.outcomes?.[0]?.class, 'lost'); assert.equal(triageEvents.length, 1);
    assert.equal(triageEvents[0].triageOnly, true); assert.equal(triageEvents[0].goals, undefined);
    assert.deepEqual(goalRuns(triageEvents, 0), { usable: 0, ended: 0 });
    const triageRow = jointKpi(triageRoot, +now, join(triageRoot, 'res')).rows[0];
    assert.equal(triageRow?.usablePrGoals, 0); assert.equal(triageRow?.endedGoals, 0); assert.equal(triageRow?.harvested, 0); assert.equal(triageRow?.usablePrRatio, null);
    return { ok: true };
  },
}];
