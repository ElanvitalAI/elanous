// FAIL-STRUCT-B408AC4C3F6061152D10-290 — Park shared main-red and unmeasured bundles instead of batch requeue
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine, type QueueStore } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PRS = [49462, 49425, 49321, 49455, 49343, 48921, 49403, 49400] as const;
const sha = (n: number) => n.toString(16).padStart(40, '0');

async function runCase(root: string, mode: 'unmeasured' | 'main-red' | 'held') {
  const dir = join(root, mode);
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
  const now = Date.UTC(2026, 11, 21, 16, 24, 50, 449);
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
    check: async (_commit, _main, cars) => mode === 'unmeasured'
      ? { verdict: 'unmeasured', detail: 'synthetic host unmeasured' }
      : mode === 'held' ? { verdict: 'green', detail: 'ok' }
      : { verdict: 'red', detail: 'main ratchet failed', signature: '["ratchet",1,["shared"]]', failingFiles: cars.length ? [] : [] },
    land: async (car) => mode === 'held' && car.pr === PRS[0]
      ? { landed: false, held: true, stopTrain: true, detail: 'held: first PR needs review' }
      : { landed: true, detail: 'landed', mergeSha: sha(car.pr) },
  };
  const serve = () => serveQueue({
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
  const result = await serve();
  const firstRows = rows.length;
  if (mode !== 'held') {
    // Re-enter the same incident through the exported serveQueue, not a shadow classifier.
    lines = PRS.map((pr) => ({ pr, note: 'green' }));
    flush();
  }
  const repeated = mode === 'held' ? undefined : await serve();
  const repeatedDone = rows.slice(firstRows).find((r) => r.event === 'train.serve-done');

  writeJsonAtomic(join(dir, 'land-rail/main-status.json'), {
    checkedAt: new Date(now).toISOString(), head: mainHead, status: 'green',
  });
  const batchAlerts: string[][] = [];
  const tick = catchTick(dir, now + 60_000, {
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
  return { result, doneRow, batchAlerts, repeated, repeatedDone, active: tick.result.active, rows };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-B408AC4C3F6061152D10-290',
    title: 'Park shared main-red and unmeasured bundles instead of batch requeue',
    async run(ctx) {
      const sortedPrs = [...PRS].sort((a, b) => a - b);
      for (const mode of ['unmeasured', 'main-red'] as const) {
        const { result, doneRow, batchAlerts, repeated, repeatedDone, active, rows } = await runCase(ctx.universeRoot, mode);
        ctx.recorder.event('case', {
          mode,
          parked: result.parked,
          requeued: result.requeued,
          doneRequeued: doneRow?.requeued,
          batchAlerts: batchAlerts.length,
        });
        if (!repeated || repeated.trains !== 1 || !repeatedDone || JSON.stringify(repeatedDone.requeued) !== '[]' || repeated.requeued.length !== 0) {
          return simWorldFailure(`${mode}: expected the repeated input to pass through one serveQueue train with requeued [], got ${JSON.stringify({ repeated, repeatedDone })}`);
        }
        const repeatedOutcome = mode === 'unmeasured' ? repeated.landed : repeated.parked;
        if (JSON.stringify([...repeatedOutcome].sort((a, b) => a - b)) !== JSON.stringify(sortedPrs)) {
          return simWorldFailure(`${mode}: expected repeat outcome ${JSON.stringify(sortedPrs)}, got ${JSON.stringify(repeatedOutcome)}`);
        }
        const actual = mode === 'unmeasured' ? result.landed : result.parked;
        if (JSON.stringify([...actual].sort((a, b) => a - b)) !== JSON.stringify(sortedPrs)) {
          return simWorldFailure(`${mode}: expected all 8 cars ${mode === 'unmeasured' ? 'landed' : 'parked'} ${JSON.stringify(sortedPrs)}, got ${JSON.stringify(actual)}`);
        }
        if (result.requeued.length !== 0) {
          return simWorldFailure(`${mode}: expected requeued [], got ${JSON.stringify(result.requeued)}`);
        }
        if (!doneRow || !Array.isArray(doneRow.requeued) || doneRow.requeued.length !== 0) {
          return simWorldFailure(`${mode}: expected train.serve-done requeued [], got ${JSON.stringify(doneRow?.requeued)}`);
        }
        if (batchAlerts.length !== 0) {
          return simWorldFailure(`${mode}: expected 0 Batch requeue alerts, got ${batchAlerts.length}: ${JSON.stringify(batchAlerts)}`);
        }
        if (mode === 'unmeasured' && rows.filter(r => r.event === 'train.unmeasured-lands').length !== 2) {
          return simWorldFailure(`unmeasured: expected 2 recorded unmeasured landings across both trains, got ${rows.filter(r => r.event === 'train.unmeasured-lands').length}`);
        }
        if (active.some(k => k.startsWith('Batch requeue:'))) {
          return simWorldFailure(`${mode}: expected catchTick active Batch requeue count 0, got ${JSON.stringify(active.filter(k => k.startsWith('Batch requeue:')))}`);
        }
      }
      const edge = await runCase(ctx.universeRoot, 'held');
      const expectedBack = [...PRS.slice(1)].sort((a, b) => a - b);
      if (JSON.stringify([...edge.result.requeued].sort((a, b) => a - b)) !== JSON.stringify(expectedBack)) {
        return simWorldFailure(`held transport: expected remaining cars requeued ${JSON.stringify(expectedBack)}, got ${JSON.stringify(edge.result.requeued)}`);
      }
      if (!Array.isArray(edge.doneRow?.requeued) || JSON.stringify([...edge.doneRow.requeued].sort((a, b) => a - b)) !== JSON.stringify(expectedBack)) {
        return simWorldFailure(`held transport: expected serve-done requeued ${JSON.stringify(expectedBack)}, got ${JSON.stringify(edge.doneRow?.requeued)}`);
      }
      if (JSON.stringify([...edge.result.landed].sort((a, b) => a - b)) !== JSON.stringify(expectedBack)) {
        return simWorldFailure(`held review: expected remaining cars landed ${JSON.stringify(expectedBack)}, got ${JSON.stringify(edge.result.landed)}`);
      }
      if (!edge.active.some(k => k.startsWith('Batch requeue:'))) {
        return simWorldFailure(`held review: expected catchTick to detect the 7-car Batch requeue, got ${JSON.stringify(edge.active)}`);
      }
      ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0 });
      return { ok: true };
    },
  },
];
