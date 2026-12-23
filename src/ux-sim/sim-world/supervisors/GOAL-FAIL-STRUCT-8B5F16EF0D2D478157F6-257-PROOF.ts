// FAIL-STRUCT-8B5F16EF0D2D478157F6-257 — Park held/stopped train cars instead of batch requeue
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { emptyTrainResult, runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine, type QueueStore } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PRS = [49401, 49400, 49392, 49304, 49300] as const;
const sha = (n: number) => n.toString(16).padStart(40, '0');

async function runStoppedTrain(root: string) {
  const dir = join(root, 'stop-train');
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
  const now = Date.UTC(2026, 11, 21, 15, 34, 45, 916);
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
    check: async () => ({ verdict: 'green', detail: 'synthetic green' }),
    land: async () => ({ landed: false, held: true, stopTrain: true, detail: 'Release cut started. Reboard for review.' }),
  };
  let runs = 0;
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
    runTrain: (cars, hooks) => {
      runs++;
      if (runs > 1) return Promise.resolve({ ...emptyTrainResult(), status: 'done' });
      return runLandTrain(cars, ports, hooks?.pickPolicy ?? policy, { ...hooks, root: dir });
    },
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
  return { result, doneRow, batchAlerts, runs };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-8B5F16EF0D2D478157F6-257-PROOF',
    title: 'Park held and stopped-train cars instead of triggering Batch requeue',
    async run(ctx) {
      const sortedPrs = [...PRS].sort((a, b) => a - b);
      const { result, doneRow, batchAlerts, runs } = await runStoppedTrain(ctx.universeRoot);
      ctx.recorder.event('case', {
        runs,
        parked: result.parked,
        requeued: result.requeued,
        doneRequeued: doneRow?.requeued,
        batchAlerts: batchAlerts.length,
      });
      if (runs !== 1) {
        return simWorldFailure('1 run', `expected 1 train run (cars parked), got ${runs}`);
      }
      if (JSON.stringify([...result.parked].sort((a, b) => a - b)) !== JSON.stringify(sortedPrs)) {
        return simWorldFailure(JSON.stringify(sortedPrs), `expected all 5 cars parked, got ${JSON.stringify(result.parked)}`);
      }
      if (result.requeued.length !== 0) {
        return simWorldFailure('[]', `expected 0 requeued cars, got ${JSON.stringify(result.requeued)}`);
      }
      if (!doneRow || !Array.isArray(doneRow.requeued) || doneRow.requeued.length !== 0) {
        return simWorldFailure('train.serve-done requeued=[]', `unexpected train.serve-done ${JSON.stringify(doneRow)}`);
      }
      if (batchAlerts.length !== 0) {
        return simWorldFailure('0 Batch requeue alerts', `FED-AUDITOR emitted Batch requeue: ${JSON.stringify(batchAlerts)}`);
      }
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0 });
      return { ok: true };
    },
  },
];
