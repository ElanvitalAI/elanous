import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldScenarios as opsScenarios } from '../ops/fu-main-e3f42d6500178e296c97.js';
import type { SimWorldScenario } from '../types.js';
import { testFirst } from './fu-main-e3f42d65-test-first.js';

const id = 'FU-MAIN-E3F42D6500178E296C97';
const incident = '25C223A3A5167CB7DF24-103';

// FU-MAIN-E3F42D6500178E296C97 · RECOVERY test failure 25C223A3A5167CB7DF24-103 · PR #49528 (bdc4babacdee).
// C1: Reproduce first (dispatchMsgPost without intent is refused by TC act-door policy with no-act-door;
//     with explicit informational intent, post -> list -> ack -> list advances the cursor and repeated
//     failure identity stays pinned) via ops/fu-main-e3f42d6500178e296c97.ts.
// E1: FU-MAIN-E3F42D6500178E296C97 is placed again after its first capsule failed (terminal aborted, evidence kept).
// U1: The fleet conductor harvests FU-MAIN-E3F42D6500178E296C97 with PR #49528 open.
export async function testFailureRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T11:30:00Z');
  const head = 'bdc4babacdeeb59d42cc44f3c28b13a6c2349e6c';
  const pr = 49528;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'src/skills/tools/ops-ledger.test.ts > ops-ledger msg tools (우편) > post → list → ack → list 왕복 · 커서 전진 · 300ms 이내',
    line: 'test failure',
    by: 'pregate:pregate-light-25c223a3a5167cb7',
    evidence: 'pregate-light-25c223a3a5167cb7: RED on base head',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798024400000,
  };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const brief = JSON.stringify({
    line: report.line,
    ref: report.ref,
    evidence: report.evidence,
    id: report.id,
    count: report.count,
  });
  const goal: GoalRow = {
    id,
    version: '0.4.25',
    kind: 'implement',
    world: 'supervisors',
    priority: 'P0',
    title: 'RECOVERY test failure ' + incident,
    done: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.',
    route: 'goal',
    external: true,
    why: 'failure-inbox ' + incident,
    status: 'placed',
    host: 'first',
    batch: 'first',
    goal: 'Reproduce first. Failure inbox row: ' + brief,
    contract: simCellContract(id),
    attempts: 0,
    at: now.toISOString(),
    triedHosts: ['first'],
    files: ['src/skills/tools/ops-ledger.test.ts'],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Reproduce first.', hosts: () => ['second'], preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: host => JSON.stringify({
      plan: { slots: { slots: 1 } },
      envelopes: [host === 'first'
        ? { id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' }
        : { id, state: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }],
    }),
    prView: p => p === pr ? { state: 'OPEN', isDraft: false, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  const firstOutcome = readLedger(d).batches.first?.outcomes?.find(o => o.goal === id);
  assert.equal(firstOutcome?.failureClass, 'aborted', `E1 expected first capsule failure class aborted, observed ${firstOutcome?.failureClass ?? 'none'}`);
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.id), [id], `E1 retry launched wrong goals: expected ${JSON.stringify([id])}, observed ${JSON.stringify(sent.map(g => g.id))}`);
  assert.deepEqual(sent.map(g => g.files), [['src/skills/tools/ops-ledger.test.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"id":"25C223A3A5167CB7DF24-103"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-E3F42D6500178E296C97-PROOF',
  title: 'Reproduces no-act-door mail refusal and info-intent round-trip, and re-places and harvests FU-MAIN-E3F42D6500178E296C97 with PR #49528 open',
  async run(ctx) {
    ctx.recorder.event('recovery.test-first', await testFirst(ctx.universeRoot));
    const opsOutcome = await opsScenarios[0]!.run(ctx);
    if (!opsOutcome.ok) return opsOutcome;
    ctx.recorder.event('recovery.test-failure', await testFailureRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
