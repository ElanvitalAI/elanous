// FU-RECOVERY-8B5F16EF0D2D478157F6-257 · body: "Batch requeue".
// Proves C1 (shared main-red batch parks instead of triggering Batch requeue),
// E1 (a failed first capsule is placed again and stays pinned to the cell),
// and U1 (the fleet conductor harvests the recovery with its PR open).
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import {
  loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, nodeVerify, nodeWrite, readLedger,
  type BatchGoalRow, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { appendJsonl, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine, type QueueStore } from '../../../land-graph/train/queue.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'FU-RECOVERY-8B5F16EF0D2D478157F6-257';
const INCIDENT = '8B5F16EF0D2D478157F6-257';
const PRS = [49462, 49425, 49321, 49455, 49343, 48921, 49403, 49400] as const;
const sha = (n: number) => n.toString(16).padStart(40, '0');

async function verifyMainRedNoBatchRequeue(root: string) {
  const dir = join(root, 'train-main-red');
  mkdirSync(join(dir, 'land-graph/train'), { recursive: true });
  const queuePath = join(dir, 'land-graph/train/hq-lane.queue');
  const trainLog = join(dir, 'land-graph/train.jsonl');
  let lines: QueueLine[] = PRS.map((pr) => ({ pr, note: 'green' }));
  const flush = () => writeFileSync(queuePath, lines.map((l) => `${l.pr}|${l.note}\n`).join(''));
  flush();
  const queue: QueueStore = {
    read: () => lines,
    take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); flush(); },
    requeue: (ls) => { lines = [...ls, ...lines]; flush(); },
  };
  const policy = parseLandTrainPolicy(readFileSync(join(policiesDir(), 'land-train.yaml'), 'utf8'));
  const now = Date.UTC(2026, 11, 22, 4, 0, 0);
  const mainHead = sha(1);
  const rows: Record<string, unknown>[] = [];
  const ledger = (row: Record<string, unknown>) => {
    const entry = { at: new Date(now).toISOString(), ...row };
    rows.push(entry);
    appendJsonl(trainLog, entry);
  };
  const ports: TrainPorts = {
    now: () => now,
    ledger,
    main: async () => mainHead,
    build: async (main, cars) => ({ commit: main + cars.map((c) => c.head).join(''), merged: [...cars], conflicts: [] }),
    check: async () => ({ verdict: 'red', detail: 'main ratchet failed', signature: '["ratchet",1,["shared"]]', failingFiles: [] }),
    land: async () => ({ landed: false, detail: 'unexpected land call' }),
  };
  const result = await serveQueue({
    queue,
    ledger,
    now: () => now,
    resolve: async (ns) => ({
      cars: ns.map((pr) => ({
        pr, head: sha(pr), files: [`src/example/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN',
      })),
      skipped: [],
    }),
    runTrain: (cars, hooks) => runLandTrain(cars, ports, hooks?.pickPolicy ?? policy, { ...hooks, root: dir }),
    wait: async () => {},
    stop: () => true,
  }, policy);

  writeJsonAtomic(join(dir, 'land-rail/main-status.json'), {
    checkedAt: new Date(now).toISOString(), head: mainHead, status: 'green',
  });
  const batchAlerts: string[][] = [];
  catchTick(dir, now + 60_000, {
    snapshot: { at: now + 60_000, count: PRS.length },
    decisions: [],
    hosts: () => ['host-a', 'host-b'],
    git: (args) => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? mainHead : '25' }),
    door: (args) => {
      if (args[2] === 'Batch requeue') batchAlerts.push([...args]);
      return { rc: 0, out: '' };
    },
  });
  const doneRow = rows.find((r) => r.event === 'train.serve-done');
  return { result, doneRow, batchAlerts };
}

async function verifyRecoveryPlacementAndHarvest(root: string) {
  const dir = join(root, 'conductor/loop-agents/fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T04:00:00Z');
  const head = 'abcdef0123456789abcdef0123456789abcdef01';
  const brief = JSON.stringify({
    line: 'Batch requeue',
    ref: 'run-batch/49462',
    evidence: 'land-graph/train.jsonl cars=49462,49425,49321,49455',
    id: INCIDENT,
    count: 1,
  });
  const goal: GoalRow = {
    id: ID,
    version: '0.4.24',
    kind: 'implement',
    world: 'ops',
    priority: 'P0',
    title: 'RECOVERY loop failure ' + INCIDENT,
    done: 'Investigate the reported failure, repair its cause and verify with a regression test.',
    route: 'goal',
    external: true,
    why: 'failure-inbox ' + INCIDENT,
    status: 'placed',
    host: 'first',
    batch: 'first',
    goal: 'Investigate the reported failure. Failure inbox row: ' + brief,
    contract: simCellContract(ID),
    attempts: 0,
    at: now.toISOString(),
    triedHosts: ['first'],
    files: ['src/land-graph/train/body.ts'],
  };
  const first = { id: 'first', host: 'first', at: now.toISOString(), state: 'placed', goals: [ID], executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [ID]: goal }, batches: { first }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
  const sent: BatchGoalRow[] = [];
  const unexpected = () => { throw Error('Unexpected external call'); };
  const ports: ConductorPorts = {
    boards: unexpected,
    boardList: () => [],
    boardSet: unexpected,
    throughput: unexpected,
    mail: unexpected,
    pregateStart: unexpected,
    pregatePoll: unexpected,
    prReady: unexpected,
    brain: async () => 'Investigate the reported failure.',
    hosts: () => ['second'],
    preemptible: () => false,
    accountPin: () => ({ account: null, why: 'sim' }),
    launch: (_host, _batch, goals) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
    readBatch: (host) => JSON.stringify({
      plan: { slots: { slots: 1 } },
      envelopes: [host === 'first'
        ? {
            id: ID,
            state: 'failed',
            summary: 'mission startup failed before receipt',
          }
        : { id: ID, state: 'done', summary: `CHILD_RESULT ${ID} pr=50999 head=${head}` }],
    }),
    prView: (pr) => pr === 50999 ? { state: 'OPEN', isDraft: false, head } : null,
  };
  const d = { dir, now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' };
  nodeHarvest(d);
  nodeAutopsy(d);
  await nodeWrite(d);
  nodeVerify(d);
  assert.equal(nodePlace(d).outcome, 'placed');
  const placedAgain = readLedger(d).goals[ID];
  assert.equal(placedAgain?.status, 'placed');
  assert.equal(placedAgain?.host, 'second');
  assert.notEqual(placedAgain?.batch, 'first');
  assert.equal(placedAgain?.why, 'failure-inbox ' + INCIDENT);
  assert.match(sent[0]?.goal ?? '', /"line":"Batch requeue"/);
  const harvested = nodeHarvest(d);
  assert.deepEqual(harvested.queued, [50999]);
  assert.equal(readLedger(d).goals[ID]?.status, 'done');
  assert.equal(readLedger(d).goals[ID]?.pr, 50999);
  return { host: placedAgain?.host, pr: readLedger(d).goals[ID]?.pr };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-8B5F16EF0D2D478157F6-257-PROOF',
    title: 'Shared main-red parks instead of batch requeue, and failed recovery re-places pinned and harvests its open PR',
    async run(ctx) {
      const sortedPrs = [...PRS].sort((a, b) => a - b);
      const { result, doneRow, batchAlerts } = await verifyMainRedNoBatchRequeue(ctx.universeRoot);
      if (JSON.stringify([...result.parked].sort((a, b) => a - b)) !== JSON.stringify(sortedPrs)) {
        return simWorldFailure(JSON.stringify(sortedPrs), `main-red: expected all 8 cars parked, got ${JSON.stringify(result.parked)}`);
      }
      if (result.requeued.length !== 0) {
        return simWorldFailure('[]', `main-red: expected 0 requeued cars, got ${JSON.stringify(result.requeued)}`);
      }
      if (!doneRow || !Array.isArray(doneRow.requeued) || doneRow.requeued.length !== 0) {
        return simWorldFailure('train.serve-done requeued=[]', `main-red: unexpected train.serve-done ${JSON.stringify(doneRow)}`);
      }
      if (batchAlerts.length !== 0) {
        return simWorldFailure('0 Batch requeue alerts', `main-red: FED-AUDITOR emitted Batch requeue: ${JSON.stringify(batchAlerts)}`);
      }
      const recovery = await verifyRecoveryPlacementAndHarvest(ctx.universeRoot);
      ctx.recorder.event('recovery.batch-requeue', { parked: result.parked.length, batchAlerts: batchAlerts.length, ...recovery });
      return { ok: true };
    },
  },
];
