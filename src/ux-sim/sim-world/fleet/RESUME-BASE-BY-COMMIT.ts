// RESUME-BASE-BY-COMMIT — a body stopped on one server goes on on another one. Headquarters checks its start by the saved commit: the
// branch of the saved work lives only on the server that ran it, and asking for it here refused the goal on every tick.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';
import { run } from './GOAL-CUT-BODY-GOES-ON-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RESUME-BASE-BY-COMMIT', title: 'Saved work starts again by its commit, not by a branch headquarters does not have',
  async run(ctx) {
    const r = await run(join(ctx.universeRoot, 'cut'), ['incomplete blocked · tool budget spent · turns 40', 'incomplete blocked · blocked on access: gh said 403']);
    ctx.recorder.event('resumed', { bodies: r.bodies.length, base: r.bodies[1]?.base ?? null, status: r.goal.status, why: r.goal.why });
    assert.equal(r.bodies.length, 2, `the saved work did not start again: ${r.goal.why}`);
    assert.match(r.bodies[1]!.base ?? '', /^[0-9a-f]{40}$/, 'the next body was not started from a commit');
    assert.deepEqual(r.files, ['part-0.ts', 'part-1.ts'], 'the next body did not have the saved file');
    return { ok: true };
  },
}, {
  id: 'CASE-HOLD-ENDS', title: 'A goal of an open case waits for its repair only as long as one cause may hold it',
  async run(ctx) {
    const policy = loadFleetConductorPolicy(), now = new Date('2026-12-28T00:00:00Z'), hours = policy.placement.sameFailureWaitHours;
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const goal = (id: string, ago: number, more: Partial<GoalRow> = {}): GoalRow => ({ id, title: id, done: 'done', version: '0.4.31', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '',
      status: 'verified', attempts: 0, at: new Date(+now - ago * 3_600_000).toISOString(), triedHosts: [], files: [`docs/${id}.md`],
      goal: `${id} — implement\n\nTask: x\n\n${contractDocumentBlock(simCellContract(id))}\n`, ...more } as GoalRow);
    const rows = [goal('JUST-FAILED', 1), goal('LONG-AGO', hours + 1), goal('CUT-WITH-WORK', 1, { goesOn: true })];
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(rows.map(g => [g.id, g])), batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    writeFileSync(join(ctx.universeRoot, 'failure-inbox.jsonl'), `${JSON.stringify({ id: 'case-time', kind: 'other', ref: 'fleet:outcome', signature: 'fleet:body-time-limit:x:child-harness', line: 'time', count: 99, submitted: +now,
      status: 'mass', mass: 'count', massAt: +now, fleetSources: rows.map(g => JSON.stringify(['b1', g.id])) })}\n`);
    const sent: string[] = [];
    nodePlace({ dir, runId: 'sim', now, policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1, batchGoalsMax: 10 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } }, ports: {
      hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }),
      prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], launch: (_h: string, _b: string, goals: readonly { id: string }[]) => { sent.push(...goals.map(g => g.id)); return { ok: true, detail: 'sim' }; },
    } } as unknown as ConductorDeps);
    ctx.recorder.event('placed', { sent });
    assert.deepEqual(sent.sort(), ['CUT-WITH-WORK', 'LONG-AGO'], 'the case held a goal for ever, or let one go that had just failed');
    return { ok: true };
  },
}];
