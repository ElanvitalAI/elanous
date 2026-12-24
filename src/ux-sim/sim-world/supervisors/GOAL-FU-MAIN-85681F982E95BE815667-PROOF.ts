import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { reproduceRecovery } from './fu-main-85681-reproduction.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-85681F982E95BE815667';
const incident = '6AF84A782EBFC6FE7FAC-2118';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const CONTRACT_OWNER_TEST = 'src/ux-sim/sim-world/contract-proof-owner.test.ts';
const PRODUCT_FILES = [
  'src/ux-sim/sim-world/guardian/main-ratchet-llm-catalog-47154.ts',
  'src/ux-sim/sim-world/judge/review-route-engine-args.ts',
  'src/ux-sim/sim-world/ops/atelier-psd-export.ts',
  'src/ux-sim/sim-world/ops/pregate-scene-only-no-focused.ts',
  'src/ux-sim/worlds/expect/judge/review-route-engine-args.json',
  'src/ux-sim/worlds/expect/ops/atelier-psd-export.json',
  'src/ux-sim/worlds/packs/judge/review-route-engine-args.yaml',
  'src/ux-sim/worlds/packs/ops/atelier-psd-export.yaml',
];

// FU-MAIN-85681F982E95BE815667 · RECOVERY test failure 6AF84A782EBFC6FE7FAC-2118 · PR #51748 (f295eced5d).
// C1: contract-proof-owner.test.ts checks that no goal contract sim proof ref names a scene registered in two or
// more world packs. PR #51748 gave unique scene IDs to the judge copy (REVIEW-ROUTE-ENGINE-ARGS-JUDGE) and ops
// copy (ATELIER-PSD-EXPORT-OPS) so each contract proof ref has a single pack owner.
// E1: FU-MAIN-85681F982E95BE815667 is placed again after its first capsule failed (terminal aborted, evidence kept).
// U1: The fleet conductor harvests FU-MAIN-85681F982E95BE815667 with PR #51748 open.
export function verifyContractProofOwner(): { ok: true } | { ok: false; diff: string } {
  const run = spawnSync('bun', ['test', CONTRACT_OWNER_TEST], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (run.status === 0) return { ok: true };
  return {
    ok: false,
    diff: `bun test exit ${run.status}\n${(run.stdout ?? '').slice(-2000)}\n${(run.stderr ?? '').slice(-2000)}`,
  };
}

export async function testFailureRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T12:00:00Z');
  const head = 'f295eced5d603b227ce0ab9945798fa44008f8eb';
  const pr = 51748;
  const report = {
    id: incident,
    kind: 'test',
    ref: `${CONTRACT_OWNER_TEST} > goal contract sim proofs have one pack no contract proof ref names a scene registered in two or more packs`,
    line: 'test failure',
    by: 'pregate:pregate-light-6af84a782ebfc6fe',
    evidence: 'pregate-light-6af84a782ebfc6fe: RED on base head',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798026000000,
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
    files: PRODUCT_FILES,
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
  assert.equal(readLedger(d).goals[id]?.status, 'verified');
  assert.equal(readLedger(d).goals[id]?.cls, 'aborted');
  assert.equal(readLedger(d).goals[id]?.attempts, 1);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  assert.equal(readLedger(d).goals[id]?.host, 'second');
  assert.deepEqual(sent.map(g => g.files), [PRODUCT_FILES]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.match(sent[0]!.goal, /"id":"6AF84A782EBFC6FE7FAC-2118"/);
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-85681F982E95BE815667-PROOF',
  title: 'Contract proof owner check passes with unique judge/ops scene IDs, and FU-MAIN-85681F982E95BE815667 is re-placed after abort and harvested with PR #51748 open',
  async run(ctx) {
    const ownerResult = verifyContractProofOwner();
    if (!ownerResult.ok) {
      return simWorldFailure(ownerResult.diff, 'GOAL-FU-MAIN-85681F982E95BE815667-PROOF contract proof owner check failed');
    }
    ctx.recorder.event('contract-proof-owner', { ok: true });
    const recovery = await reproduceRecovery(ctx);
    if (!recovery.ok) return recovery;
    ctx.recorder.event('recovery.test-failure', await testFailureRecovery(ctx.universeRoot));
    return { ok: true };
  },
}];
