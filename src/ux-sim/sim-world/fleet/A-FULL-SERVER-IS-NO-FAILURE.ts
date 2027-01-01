// A-FULL-SERVER-IS-NO-FAILURE — 12-31: 14 of 39 failures of one case had only waited 20 minutes for a place on a busy server and never began. They were counted:
// a re-place each time (the seventh makes a card), a refusal of an asked goal (the third ends it), and one more source of a case that holds other goals.
// Real: placement, harvest, the inbox of failures. Synthetic: the servers and what they answer, in the words they really used.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-31T05:00:00.000Z'), HOUR = 3_600_000;
const FULL = (host: string): string => `slot-timeout: no slot on ${host} within 20 min (re-measured every 60s): limited by cpu (ram 10 · cpu 0 · llm —)`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-FULL-SERVER-IS-NO-FAILURE', title: 'A goal that found no place on a server goes back into the line, and nothing about it is counted',
  async run(ctx) {
    const policy = loadFleetConductorPolicy();
    const world = (name: string, goals: Record<string, object>, batches: object = {}) => {
      const root = join(ctx.universeRoot, name), dir = join(root, 'loop-agents', 'fleet-conductor'), sent: string[] = []; mkdirSync(dir, { recursive: true });
      const row = (id: string, more: object) => ({ id, title: id, done: 'done', version: '0.4.35', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified', at: new Date(T0).toISOString(), attempts: 0, triedHosts: [],
        files: [`docs/${id}.md`], goal: `${id} — implement\n\nTask: x\n\n${contractDocumentBlock(simCellContract(id))}\n`, ...more });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(Object.entries(goals).map(([id, more]) => [id, row(id, more)])), batches, pregates: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
      const deps = (ms: number, ports: object) => ({ dir, runId: 'sim', now: new Date(ms), policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } }, ports }) as unknown as ConductorDeps;
      const place = (ms: number, hosts: string[]): string[] => { const before = sent.length;
        nodePlace(deps(ms, { hosts: () => hosts, preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }), prView: () => null,
          crossStatus: () => new Map(), mainSubjectsRead: () => [], mail: () => true, mergedOnMain: () => false,
          launch: (host: string, _b: string, rows: readonly { id: string }[]) => { sent.push(...rows.map(g => `${g.id}@${host}`)); return { ok: true, detail: 'sim' }; } })); return sent.slice(before).sort(); };
      /** What the server says of each goal; a refusal word, or a full server in its own words. */
      const answer = (ms: number, said: Record<string, string>): void => { nodeHarvest(deps(ms, { mail: () => true, prView: () => null, readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: Object.entries(said).map(([id, word]) => ({ id, stage: 'S6', reason: 'verify/wall-timeout',
        ...(word === 'full' ? { state: 'refused', refusal: 'slot-timeout', summary: FULL('pad-1') } : word === 'no-account' ? { state: 'refused', refusal: word, summary: 'no account on this server' } : { state: 'blocked', summary: word }) })) }) })); };
      return { root, place, answer, goals: (): Record<string, GoalRow> => readLedger({ dir }).goals };
    };
    // More often than a goal may be placed again for a fault of its server: still in line, and nothing on its row says it failed.
    const w = world('alone', { A: {} }); let at = T0;
    for (let i = 0; i <= policy.infraFailure.requeueMax + 1; i++) {
      assert.deepEqual(w.place(at += HOUR, ['pad-1']), ['A@pad-1'], `round ${i}: it is placed`); w.answer(at += HOUR, { A: 'full' });
      const g = w.goals().A!; assert.deepEqual([g.status, g.attempts, g.infraRequeues ?? 0, g.cls ?? null, g.triedHosts], ['verified', 0, 0, null, []], `round ${i}: ${g.why}`);
    }
    assert.deepEqual(failures(w.root), [], 'no case knows it');
    assert.deepEqual(w.place(at + 60_000, ['pad-1', 'pad-2']), ['A@pad-2'], 'the server that had no place is not the first one asked again');
    // The same beside a goal of the batch that did run and failed, which stays a failure.
    const two = world('beside', { A: {}, B: {} }); assert.equal(two.place(T0, ['pad-1']).length, 2);
    two.answer(T0 + HOUR, { A: 'full', B: 'incomplete: the tests stayed red' });
    assert.equal(two.goals().A!.status, 'verified'); assert.notEqual(two.goals().B!.status, 'verified', two.goals().B!.why);
    assert.ok(failures(two.root).every(f => !JSON.stringify(f).includes('slot-timeout')), 'a full server opens no case');
    // An asked goal is ended by its third refusal, and a full server is none.
    const asked = world('asked', { A: { askRunId: 'run-a', refusedBy: ['pad-8', 'pad-9'] } }); asked.place(T0, ['pad-1']); asked.answer(T0 + HOUR, { A: 'full' });
    assert.deepEqual([asked.goals().A!.status, asked.goals().A!.refusedBy], ['verified', ['pad-8', 'pad-9']]);
    asked.place(T0 + 2 * HOUR, ['pad-1']); asked.answer(T0 + 3 * HOUR, { A: 'no-account' }); assert.equal(asked.goals().A!.status, 'failed', asked.goals().A!.why);
    // A case that already wrote such a wait down holds the goal no longer; one that really failed of it stays, also when its last run found no place.
    const outcome = (goal: string, reason: string, cls: string) => ({ goal, class: cls, reason, reportedReason: 'verify/wall-timeout' });
    const past = (id: string, h: number, outcomes: object[]) => ({ id, host: 'pad-1', state: 'harvested', at: new Date(T0 - h * HOUR).toISOString(), finishedAt: new Date(T0 - h * HOUR).toISOString(), goals: outcomes.map(o => (o as { goal: string }).goal), outcomes, failuresTold: true });
    const held = world('held', { WAITED: { batch: 'b2' }, FAILED: { batch: 'b2' } }, { b1: past('b1', 3, [outcome('FAILED', 'the check did not end', 'agent-fail')]), b2: past('b2', 2, [outcome('WAITED', FULL('pad-1'), 'preflight'), outcome('FAILED', FULL('pad-1'), 'preflight')]) });
    writeFileSync(join(held.root, 'failure-inbox.jsonl'), `${JSON.stringify({ id: 'AAAABBBBCCCCDDDDEEEE-1', kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: 'fleet:reason:x', line: 'verify/wall-timeout', count: 3, submitted: T0, lastSeen: T0, status: 'mass', mass: 'count', massAt: T0,
      fleetSources: [['b1', 'FAILED'], ['b2', 'WAITED'], ['b2', 'FAILED']].map(x => JSON.stringify(x)) })}\n`);
    assert.deepEqual(held.place(T0, ['pad-2']), ['WAITED@pad-2']);
    ctx.recorder.event('fleet.full-server', { rounds: policy.infraFailure.requeueMax + 2 });
    return { ok: true };
  },
}];
