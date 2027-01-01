import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export function placeCaseFixture(ctx: SimWorldScenarioContext, closure?: { status: 'closed'; proof?: string }, kept = false): string[] {
    const now = new Date('2026-12-27T00:00:00.000Z');
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const goal = (id: string, cls: string): GoalRow => ({
      id, title: id, done: 'done', version: '0.4.30', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified', at: now.toISOString(), attempts: 0, triedHosts: [], files: [`docs/${id}.md`], cls,
      goal: `${id} — implement\n\nTask: x\n\n${contractDocumentBlock(simCellContract(id))}\n`,
    } as unknown as GoalRow);
    const goals = Object.fromEntries([goal('HELD-1', 'environment'), goal('HELD-2', 'environment'), goal('HELD-3', 'environment'), goal('HELD-4', 'environment'), goal('FREE-1', 'other'), goal('FREE-2', 'other'), goal('FREE-3', 'other'), goal('FREE-4', 'other')].map(g => [g.id, g]));
    // An earlier run of it ended for memory. Only a stop in the case's own run frees a goal (MEMORY-STOP-IS-NO-CASE-HOLD).
    goals['HELD-1']!.memoryStop = { host: 'old-host', totalMb: 4096, mb: 4096, at: '2026-12-26T00:00:00.000Z', batch: 'earlier-batch' };
    const batches = kept ? { 'failed-batch': { id: 'failed-batch', host: 'old-host', state: 'harvested', goals: ['HELD-1'], at: '2026-12-26T00:00:00Z' } } : {};
    if (kept) {
      goals['HELD-1']!.host = 'old-host'; goals['HELD-1']!.batch = 'failed-batch';
      writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify({ hosts: {}, goals: { 'HELD-1': { goal: 'HELD-1', host: 'old-host', head: 'a'.repeat(40), ref: 'refs/kept/HELD-1', at: '2026-12-26T01:00:00Z' } } }));
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const sent: string[] = [];
    const p = loadFleetConductorPolicy();
    const d = { dir, runId: 'sim', now, policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1, batchGoalsMax: 10 }, yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } }, ports: {
      hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }), prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], launch: (_host: string, _batch: string, rows: readonly { id: string }[]) => { sent.push(...rows.map(g => g.id)); return { ok: true, detail: 'sim' }; },
    } } as unknown as ConductorDeps;
    writeFileSync(join(ctx.universeRoot, 'failure-inbox.jsonl'), `${JSON.stringify({ id: 'case-environment', kind: 'other', ref: 'fleet:outcome', signature: 'fleet:reason:["incomplete merge","implement","capsule"]', line: 'incomplete merge', count: 229, submitted: +now, status: 'mass', mass: 'count', massAt: +now, fleetStage: 'implement', fleetBodyKind: 'capsule', fleetSources: [JSON.stringify(['failed-batch', 'HELD-1']), JSON.stringify(['failed-batch', 'HELD-2'])], ...closure })}\n`);
    nodePlace(d);
    ctx.recorder.event('placement', { sent });
    return sent;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-HOLDS-ITS-KIND-KEEPS-WORK-REST-OPEN',
  title: 'An open mass case limits placement of its own kind',
  async run(ctx) {
    const sent = placeCaseFixture(ctx);
    assert.deepEqual(sent.filter(id => id.startsWith('FREE')).sort(), ['FREE-1', 'FREE-2', 'FREE-3', 'FREE-4'], 'unrelated goals continue to be placed');
    assert.deepEqual(sent.filter(id => id === 'HELD-1' || id === 'HELD-2'), [], 'goals named by the open case are not retried');
    assert.ok(sent.filter(id => id.startsWith('HELD')).length <= 1, 'only one goal of the open case kind is placed');
    return { ok: true };
  },
}];
