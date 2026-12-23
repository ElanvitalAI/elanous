import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldScenarios as opsScenarios } from '../ops/fu-main-fb1217013e65e4b47c61.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const id = 'FU-MAIN-FB1217013E65E4B47C61';
const incident = '92C6BEDAB606CE417CCE-113';

// C1: Run the shipped ops/FU-MAIN-FB1217013E65E4B47C61 entry point (#49855, #51915) and verify:
// 1) failure-inbox recordFailure hash formula,
// 2) bun test runner discovery (unbalanced ')' suite + parameterized test.each),
// 3) pinned main revision check (rejects PR head checkout + read failures),
// 4) unresolved target 92C6BEDAB606CE417CCE-113 remains red with original failure report needed.
async function verifyC1(ctx: SimWorldScenarioContext) {
  const c1Root = join(ctx.universeRoot, 'c1-ops-probe');
  mkdirSync(c1Root, { recursive: true });
  const events: Array<{ kind: string; data: unknown }> = [];

  // Gate hosts do not set CLAUDECODE/AGENT/REPL_ID; under them bun test omits `(pass)` lines.
  const prevEnv = {
    CLAUDECODE: process.env.CLAUDECODE,
    AGENT: process.env.AGENT,
    REPL_ID: process.env.REPL_ID,
  };
  delete process.env.CLAUDECODE;
  delete process.env.AGENT;
  delete process.env.REPL_ID;

  try {
    const out = await opsScenarios[0]!.run({
      ...ctx,
      universeRoot: c1Root,
      recorder: { ...ctx.recorder, event: (kind: string, data: unknown) => events.push({ kind, data }) },
    });
    assert.deepEqual(out, {
      ok: false,
      diff: 'original failure report needed',
      reason: 'original test identity for failure 92C6BEDAB606CE417CCE-113 cannot be restored; unresolved',
    });
    assert.deepEqual(events.map((e) => e.kind), ['fixture-failure', 'runner-discovery', 'main-revision-check']);
    const runnerData = events[1]!.data as { parenSuiteFound?: boolean; parameterizedFound?: boolean };
    assert.equal(runnerData.parenSuiteFound, true, 'expected unbalanced paren suite to be discovered');
    assert.equal(runnerData.parameterizedFound, true, 'expected parameterized test.each to be discovered');
    const mainData = events[2]!.data as { prHeadRejected?: boolean; readFailureRejected?: boolean };
    assert.equal(mainData.prHeadRejected, true, 'expected PR head checkout to be rejected');
    assert.equal(mainData.readFailureRejected, true, 'expected read failure to be rejected');
    return { events: events.map((e) => e.kind), unresolvedRed: true };
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// E1 + U1: FU-MAIN-FB1217013E65E4B47C61 is placed again after its first capsule failed,
// and the fleet conductor harvests FU-MAIN-FB1217013E65E4B47C61 with PR #51915 open.
async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T12:00:00Z');
  const head = '02bfb3ae7f6fdc492f9de6e5137db713bb247dd3';
  const pr = 51915;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'src/ux-sim/sim-world/ops/fu-main-fb1217013e65e4b47c61.test.ts',
    line: 'test failure',
    by: 'pregate',
    evidence: 'RED on runner discovery / pinned main check',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798027200000,
  };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const brief = JSON.stringify({ line: report.line, ref: report.ref, evidence: report.evidence, id: report.id, count: report.count });
  const files = [
    'src/ux-sim/sim-world/ops/fu-main-fb1217013e65e4b47c61.ts',
    'src/ux-sim/sim-world/ops/fu-main-fb1217013e65e4b47c61.test.ts',
    'src/ux-sim/worlds/expect/ops/fu-main-fb1217013e65e4b47c61.json',
  ];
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
    files,
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'supervisors' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected, boardList: () => [], boardSet: unexpected, throughput: unexpected, mail: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
    brain: async () => 'Reproduce first.',
    hosts: () => ['second'],
    preemptible: () => false,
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
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [files]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"line":"test failure","ref":"src\/ux-sim\/sim-world\/ops\/fu-main-fb1217013e65e4b47c61\.test\.ts"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-FB1217013E65E4B47C61-PROOF',
  title: 'ops/FU-MAIN-FB1217013E65E4B47C61 probes runner discovery and pinned main, re-places after abort, and harvests with PR #51915 open',
  async run(ctx) {
    const c1 = await verifyC1(ctx);
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { ...c1, ...conductor });
    return { ok: true };
  },
}];
