import { strict as assert } from 'node:assert';
import { simCellContract } from '../fleet/cell-contract.js';
import { runHomeostasisReleaseProof } from '../guardian/guardian-homeostasis-release.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type GoalRow, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchRow, goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-58A1CB9C1740BBCC59CC';
const incident = 'A412DF28FA1E454028DF-740';
const TEST_FILE = 'src/ux-sim/sim-world/guardian/guardian-homeostasis-release.ts';
// E1 + U1: FU-MAIN-58A1CB9C1740BBCC59CC is placed again after its first capsule failed,
// and the fleet conductor harvests FU-MAIN-58A1CB9C1740BBCC59CC with a simulated PR open.
export async function verifyConductorRecovery(root: string) {
  const dir = join(root, 'loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T17:32:36Z');
  const head = 'abcdef1234567890abcdef1234567890abcdef12';
  const pr = 321;
  const report = {
    id: incident,
    kind: 'test',
    ref: TEST_FILE,
    line: 'test failure',
    by: 'pregate',
    evidence: 'test failure reported on main',
    status: 'routed',
    cell: id,
    goalId: id,
    count: 1,
    submitted: 1798047156000,
  };
  writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify(report) + '\n');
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
    files: [TEST_FILE],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [id], executionPath: 'capsule' };
  // One failed capsule among completed fleet work is not a fleet-wide mass failure.
  const completed = { id: 'completed', host: 'other', at: now.toISOString(), state: 'harvested', goals: Array.from({ length: 10 }, (_, i) => `completed-${i}`), executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { first, completed }, pregates: {} }));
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
  assert.deepEqual(sent.map(g => g.files), [[TEST_FILE]]);
  assert.deepEqual(nodeHarvest(d).queued, [pr]);
  assert.equal(readLedger(d).goals[id]?.pr, pr);
  assert.equal(readLedger(d).goals[id]?.status, 'done');
  assert.ok(sent[0]!.goal.includes(TEST_FILE));
  return { host: readLedger(d).goals[id]?.host, pr: readLedger(d).goals[id]?.pr };
}

const scene = `GOAL-${id}-PROOF`;
const proof = { kind: 'sim', ref: `supervisors/${scene}`, status: 'new' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.', security4: 'none', proof }],
  edges: [{ id: 'E1', case: `${id} is placed again after its first capsule failed`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `The fleet conductor harvests ${id} with its PR open`, proof }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene, title: 'Main recovery test, failed capsule replacement and simulated open PR harvest',
  async run(ctx) {
    // The scene is not a Bun test file; execute its actual assertions in this isolated universe.
    const result = await runHomeostasisReleaseProof(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('recovery.test', { scenario: 'GUARDIAN-HOMEOSTASIS-RELEASE', passed: true });

    const w = world(ctx.universeRoot, 'replacement', { goals: [{ ...goal(id, 'placed', 'old'), version: '0.4.25', done: contract.core[0]!.claim, goal: `${contract.core[0]!.claim}\n\n${contractDocumentBlock(contract)}\n` }], batches: [batchRow('old', [id]), { ...batchRow('completed', Array.from({ length: 10 }, (_, i) => `completed-${i}`), 'other'), state: 'harvested' }], hosts: ['h1', 'h2'] });
    const dep = w.d('replacement');
    dep.ports.readBatch = () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'ENOSPC: no space left on device' }] });
    nodeHarvest(dep); nodeAutopsy(dep);
    const failed = w.goals()[id];
    nodePlace(dep);
    const replaced = w.goals()[id];
    if (failed?.status !== 'verified' || replaced?.status !== 'placed' || !replaced.batch || replaced.batch === 'old' || !w.seen.launched.some(x => x.endsWith(':' + id)))
      return { ok: false, reason: 'E1: failed capsule was not placed again', diff: JSON.stringify({ failed, replaced, launched: w.seen.launched }) };
    ctx.recorder.event('recovery.replaced', { old: 'old', batch: replaced.batch });

    // Exercise the alternate PR path with simulated external ports, not a claim that this green recovery has a live PR.
    const dir = join(ctx.universeRoot, 'harvest'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z');
    const batch = 'first', pr = 49193, head = 'a'.repeat(40);
    const ledger: Ledger = { goals: { [id]: { id, title: id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0', done: 'Open a PR', route: 'goal', why: '', status: 'placed', batch, host: 'worker', attempts: 1, at: now.toISOString(), triedHosts: [] } }, batches: { [batch]: { id: batch, host: 'worker', goals: [id], at: now.toISOString(), state: 'placed', account: null, executionPath: 'mission', missionId: 'mission-one' } }, pregates: {} };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const looked: number[] = [];
    const ports = { readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }), prView: (n: number) => { looked.push(n); return { state: 'OPEN', head, isDraft: false }; } } as unknown as ConductorPorts;
    const d = { dir, now, ports, policy: loadFleetConductorPolicy(undefined, ctx.universeRoot), runId: ctx.scenarioId };
    nodeHarvest(d);
    const observed = readLedger(d);
    if (observed.batches[batch]?.state !== 'harvested' || observed.goals[id]?.pr !== pr || !looked.includes(pr))
      return { ok: false, reason: 'U1: conductor did not harvest simulated open PR', diff: JSON.stringify({ batch: observed.batches[batch], goal: observed.goals[id], looked }) };
    ctx.recorder.event('recovery.harvest', { simulated: true, pr });
    const conductor = await verifyConductorRecovery(ctx.universeRoot);
    ctx.recorder.event('recovery.test-failure', { testFile: TEST_FILE, ...conductor });
    return { ok: true };
  },
}];
