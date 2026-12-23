import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-577F82418C4F4DD38C43-1305';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A first capsule that dies before any commit is replaced — the same goal is placed again and the retry keeps its file pin through PR harvest',
  async run({ universeRoot, recorder }) {
    const dir = join(universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-22T09:00:00.000Z';
    const policy = loadFleetConductorPolicy();
    // The reported record for 1305: a loop capsule that died before producing anything.
    const row = { id: '577F82418C4F4DD38C43-1305', kind: 'loop', status: 'failed', ref: 'batch:sim',
      line: 'Body subagent: failed', evidence: JSON.stringify({ host: null, body: 'subagent', state: 'failed', heartbeatAt: at, cell: null }) };
    const report = (evidence: string) => appendFileSync(join(universeRoot, 'failure-inbox.jsonl'),
      JSON.stringify({ ...row, evidence }) + '\n');
    report(row.evidence);
    const candidate = { id, version: '0.4.24', kind: 'implement' as const, world: 'ops', priority: 'P0',
      title: 'RECOVERY loop failure', done: 'Investigate the reported failure, repair its cause and verify with a regression test.',
      contract: simCellContract(id) };
    const goal: GoalRow = { ...candidate, route: 'goal', why: 'failure-inbox ' + row.id, status: 'verified',
      at, attempts: 0, triedHosts: [], files: ['src/kit/fleet-conductor/graph-nodes.ts'] };
    goal.goal = writeGoal(candidate, 'RECOVERY inbox. Failure data only: ' + JSON.stringify(row).replaceAll('{', '\\u007b'), policy);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const sent: BatchGoalRow[] = [];
    const prView = { state: 'OPEN', isDraft: true, head: 'deadbeef1305deadbeef1305deadbeef1305dea' };
    const ports = {
      failureFacts: liveGoalFactPorts(universeRoot).failureFacts,
      hosts: () => sent.length ? ['second'] : ['first'], preemptible: () => false,
      batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8 }),
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host: string, _batch: string, goals: readonly BatchGoalRow[]) => {
        sent.push(...goals);
        return { ok: true, detail: 'started' };
      },
      // The first attempt dies before any commit — its envelope carries the capsule's own infra code
      // (missing dependencies at startup), no CHILD_RESULT line.
      readBatch: (host: string) => host === 'first'
        ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed',
          summary: 'capsule died before any commit: worktree dependencies unavailable' }] })
        // The replacement finishes while the pull request is still open.
        : JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done',
          summary: `CHILD_RESULT ${id} pr=530 head=deadbeef1305deadbeef1305deadbeef1305dea` }] }),
      prView: () => prView,
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date(at), runId: 'sim', ports,
      policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } } };
    // C1: the reporter owes the error text — an instance-only record is held, no capsule is spent on it.
    const held = nodePlace(d);
    assert.notEqual(held.outcome, 'placed');
    assert.equal(sent.length, 0);
    const holds = held.holds as readonly { code: string; goals: number }[] | undefined;
    assert.ok(holds?.some(h => h.code === 'no-detail' && h.goals >= 1), 'the tick records a no-detail hold');
    // The detailed report opens the repair: the first capsule launches carrying the file pin.
    d.now = new Date('2026-12-22T09:01:00.000Z');
    report('capsule died before any commit: worktree dependencies unavailable');
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.goal, /worktree dependencies unavailable/);
    assert.deepEqual(sent[0]!.files, ['src/kit/fleet-conductor/graph-nodes.ts']);
    // E1: the first capsule dies before any commit — the SAME goal is placed again (a replacement capsule, never a dropped goal).
    // Harvest marks the failed envelope `autopsy`; the autopsy tick reads the capsule's infra code, spends NO attempt
    // (FLEET-INFRA-FAILURE-NO-ATTEMPT) and puts the goal back to `verified` for another host.
    nodeHarvest(d);
    assert.equal(readLedger(d).goals[id]!.status, 'autopsy');
    assert.equal(nodeAutopsy(d).outcome, 'ok');
    const after1 = readLedger(d).goals[id]!;
    assert.equal(after1.status, 'verified');
    assert.equal(after1.attempts, 0, 'an infra requeue never counts an attempt');
    assert.equal(after1.infraRequeues, 1);
    d.now = new Date('2026-12-22T09:02:00.000Z');
    assert.equal(nodePlace(d).outcome, 'placed');
    assert.ok(sent.length >= 2, 'the replacement capsule is launched on a fresh host');
    assert.deepEqual(sent[1]!.files, ['src/kit/fleet-conductor/graph-nodes.ts']);
    assert.match(sent[1]!.goal, /worktree dependencies unavailable/);
    // U1: the replacement is harvested while its PR is open — the goal closes done with the PR pinned for pregate.
    nodeHarvest(d);
    const ledger = readLedger(d);
    assert.equal(ledger.goals[id]!.status, 'done');
    assert.equal(ledger.goals[id]!.pr, 530);
    assert.equal(ledger.pregates['530']!.state, 'queued');
    recorder.event('recovery-replacement-1305', { replacedAfterFailure: true, launches: sent.length, pr: ledger.goals[id]!.pr, prOpenWhileHarvested: prView.state === 'OPEN' });
    return { ok: true };
  },
}];
