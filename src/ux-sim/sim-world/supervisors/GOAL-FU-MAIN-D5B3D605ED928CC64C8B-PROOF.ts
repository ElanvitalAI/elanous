import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { exerciseTabClose } from '../ops/fu-recovery-99ab2c6090927b04edab-1252.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-D5B3D605ED928CC64C8B';
const incident = 'C3DA0F71012ACA10B55D-1584';

// C1: Reproduce first and update the out-of-date RECOVERY tab-close test (#52062)
// so intentional live-tab closes stay silent while a crashed hand tab (code 17 exit)
// is reported once to RUN-DOCTOR via failure-inbox.jsonl and pod tab closes stay failed.
function verifyRecoveryTabClose(root: string): { closed: number; crashed: number } {
  const c1Root = join(root, 'c1');
  mkdirSync(c1Root, { recursive: true });
  const outcome = exerciseTabClose(c1Root);
  assert.deepEqual(outcome, { closed: 0, crashed: 1 });
  return outcome;
}

// E1 + U1: FU-MAIN-D5B3D605ED928CC64C8B is placed again after its first capsule failed,
// and the fleet conductor harvests FU-MAIN-D5B3D605ED928CC64C8B with PR #52062 open.
async function verifyConductorRecovery(root: string) {
  const conductorRoot = join(root, 'conductor');
  const dir = join(conductorRoot, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T09:00:00Z');
  const head = '623be70d7e498089744b12c8cbcd057aff91adda';
  const pr = 52062;
  const report = {
    id: incident,
    kind: 'test',
    ref: 'src/ux-sim/sim-world/ops/fu-recovery-99ab2c6090927b04edab-1252.ts',
    line: 'test failure',
    by: 'pregate',
    evidence: 'RED on main until #52062 updated crashed-hand-once expectation',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798016400000,
  };
  writeFileSync(join(conductorRoot, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
  const brief = JSON.stringify({ line: report.line, ref: report.ref, evidence: report.evidence, id: report.id, count: report.count });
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
    files: ['src/ux-sim/sim-world/ops/fu-recovery-99ab2c6090927b04edab-1252.ts'],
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
  assert.deepEqual(sent.map(g => g.files), [['src/ux-sim/sim-world/ops/fu-recovery-99ab2c6090927b04edab-1252.ts']]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"line":"test failure","ref":"src\/ux-sim\/sim-world\/ops\/fu-recovery-99ab2c6090927b04edab-1252\.ts"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-D5B3D605ED928CC64C8B-PROOF',
  title: 'RECOVERY tab-close test passes with crashed-hand-once expectation and FU-MAIN-D5B3D605ED928CC64C8B re-places and harvests with PR #52062 open',
  async run(ctx) {
    const c1 = verifyRecoveryTabClose(ctx.universeRoot);
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { ...c1, ...conductor });
    return { ok: true };
  },
}];
