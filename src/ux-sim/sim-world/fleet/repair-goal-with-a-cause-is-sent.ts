import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type BatchGoalRow, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-GOAL-WITH-A-CAUSE-IS-SENT', title: 'Evidence cards return to placement when the cause arrives',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const ids = ['FU-RECOVERY-PINNED', 'FU-RECOVERY-RECORD', 'FU-RECOVERY-LATER', 'FU-RECOVERY-EMPTY'];
    const rows = ids.map(id => ({ id, title: id, done: 'repair', version: '0.0.7', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified', at: '2026-12-22T00:00:00Z', attempts: 0, triedHosts: [], files: id.endsWith('PINNED') ? ['src/example.ts'] : [], goal: `${id}\n\n${contractDocumentBlock(simCellContract(id))}\n` } as GoalRow));
    // The last two start with neither a file nor a record or task.
    rows[2]!.goal = ''; rows[3]!.goal = '';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(rows.map(g => [g.id, g])), batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const record = (id: string, evidence: string) => ({ id: id.replace('FU-RECOVERY-', ''), cell: id, kind: 'loop', status: 'routed', line: `Body ${id}: stalled`, ref: 'batch:synthetic', evidence });
    const inbox = join(root, 'failure-inbox.jsonl');
    writeFileSync(inbox, [record(ids[0]!, 'EPIPE pinned synthetic cause'), record(ids[1]!, 'EPIPE record-only synthetic cause')].map(r => JSON.stringify(r)).join('\n') + '\n');
    const sent: BatchGoalRow[] = [], p = loadFleetConductorPolicy();
    const d = { dir, runId: 'sim', now: new Date('2026-12-22T00:01:00Z'), policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } }, ports: {
      hosts: () => ['hand'], preemptible: () => false, batchHost: () => ({ hostname: 'hand', totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }), prView: () => null,
      ...liveGoalFactPorts(root), cellBodies: () => new Map(), launch: (_host: string, _batch: string, goals: readonly BatchGoalRow[]) => { sent.push(...goals); return { ok: true, detail: 'sim' }; },
    } } as unknown as ConductorDeps;
    nodePlace(d);
    assert.deepEqual(new Set(sent.map(g => g.id)), new Set(ids.slice(0, 2)));
    assert.match(sent.find(g => g.id === ids[0])!.goal, /EPIPE pinned synthetic cause/);
    assert.match(sent.find(g => g.id === ids[1])!.goal, /EPIPE record-only synthetic cause/);
    assert.deepEqual(sent.find(g => g.id === ids[0])!.files, ['src/example.ts']);
    for (const id of ids.slice(2)) {
      const card = readLedger(d).goals[id]!;
      assert.equal(card.status, 'card'); assert.match(card.why, /no files or records/);
    }
    nodePlace(d);
    assert.equal(sent.length, 2);
    appendFileSync(inbox, JSON.stringify(record(ids[2]!, 'EPIPE arrived later synthetic cause')) + '\n');
    nodePlace(d);
    assert.equal(sent.length, 3);
    assert.equal(sent[2]!.id, ids[2]);
    assert.match(sent[2]!.goal, /EPIPE arrived later synthetic cause/);
    assert.equal(readLedger(d).goals[ids[3]!]!.status, 'card');
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(events.filter(e => e.kind === 'body-wrap-evidence' && e.cell === ids[3] && e.outcome === 'none').length, 1);
    ctx.recorder.event('repair-evidence', { sent: sent.map(g => g.id), emptyCards: 1 });
    return { ok: true };
  },
}];
