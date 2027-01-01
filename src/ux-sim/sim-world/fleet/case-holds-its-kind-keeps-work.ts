import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-HOLDS-ITS-KIND-KEEPS-WORK',
  title: 'An open case holds its own kind and keeps finished work',
  async run(ctx) {
    const now = new Date('2026-12-27T00:00:00.000Z');
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const goal = (id: string, cls: string): GoalRow => ({
      id, title: id, done: 'done', version: '0.4.30', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified', at: now.toISOString(), attempts: 0, triedHosts: [], files: [`docs/${id}.md`], cls,
      goal: `${id} — implement\n\nTask: x\n\n${contractDocumentBlock(simCellContract(id))}\n`,
    } as unknown as GoalRow);
    const goals = Object.fromEntries([goal('HELD-1', 'environment'), goal('HELD-2', 'environment'), goal('HELD-3', 'environment'), goal('HELD-4', 'environment'), goal('FREE-1', 'other'), goal('FREE-2', 'other'), goal('FREE-3', 'other'), goal('FREE-4', 'other')].map(g => [g.id, g]));
    goals['HELD-1']!.progressAt = '2026-12-20T00:00:00.000Z';
    goals['HELD-2']!.goesOn = true;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const sent: string[] = [];
    const p = loadFleetConductorPolicy();
    const d = { dir, runId: 'sim', now, policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1, batchGoalsMax: 10 }, yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } }, ports: {
      hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }), prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], launch: (_host: string, _batch: string, rows: readonly { id: string }[]) => { sent.push(...rows.map(g => g.id)); return { ok: true, detail: 'sim' }; },
    } } as unknown as ConductorDeps;
    writeFileSync(join(ctx.universeRoot, 'failure-inbox.jsonl'), `${JSON.stringify({ id: 'case-environment', kind: 'other', ref: 'fleet:outcome', signature: 'fleet:environment:implement:capsule', line: 'environment', count: 229, submitted: +now, status: 'mass', mass: 'count', massAt: +now, fleetStage: 'implement', fleetBodyKind: 'capsule', fleetSources: [JSON.stringify(['failed-batch', 'HELD-1']), JSON.stringify(['failed-batch', 'HELD-2'])] })}\n`);
    nodePlace(d);
    assert.deepEqual(sent.filter(id => id.startsWith('FREE')).sort(), ['FREE-1', 'FREE-2', 'FREE-3', 'FREE-4'], 'unrelated goals continue to be placed');
    assert.deepEqual(sent.filter(id => id === 'HELD-1' || id === 'HELD-2'), [], 'failed goals belonging to an open case are not retried on another host');
    assert.deepEqual(sent.filter(id => id.startsWith('HELD')).sort(), ['HELD-3', 'HELD-4'], 'goals the case does not name go on, although they failed in the same way');
    assert.equal(Object.values(readLedger(d).goals).filter(g => g.status === 'verified' && g.cls === 'environment').length, 2);
    ctx.recorder.event('placement', { sent });
    return { ok: true };
  },
}];
