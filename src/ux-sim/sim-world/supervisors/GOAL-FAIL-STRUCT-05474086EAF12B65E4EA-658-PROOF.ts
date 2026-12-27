import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { opsNumber, policiesDir } from '../../../kit/ops-values/reader.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine, type QueueStore } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PRS = [49628, 49529, 49618, 49072, 49403, 49400, 49392, 49359, 49566, 49458] as const;
const sha = (n: number) => n.toString(16).padStart(40, '0');

type Mode = 'revalidation' | 'rebuild-fail' | 'mid-land-verify' | 'stop-train';

async function runCase(root: string, mode: Mode) {
  const dir = join(root, mode);
  mkdirSync(join(dir, 'land-graph/train'), { recursive: true });
  let lines: QueueLine[] = PRS.map((pr) => ({ pr, note: 'green' }));
  const queue: QueueStore = {
    read: () => lines,
    take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); },
    requeue: (ls) => { lines = [...ls, ...lines]; },
  };
  const policy = parseLandTrainPolicy(readFileSync(join(policiesDir(), 'land-train.yaml'), 'utf8'));
  const now = Date.UTC(2026, 11, 21, 19, 41, 4, 310);
  const mainHead = sha(1);
  const rows: Record<string, unknown>[] = [];
  const trainLog = join(dir, 'land-graph/train.jsonl');
  const ledger = (row: Record<string, unknown>) => {
    const entry = { at: new Date(now).toISOString(), ...row };
    rows.push(entry);
    appendJsonl(trainLog, entry);
  };
  let verifyCalls = 0;
  let buildCalls = 0;
  let landCalls = 0;
  const ports: TrainPorts = {
    now: () => now,
    ledger,
    main: async () => mainHead,
    build: async (main, cars) => {
      buildCalls++;
      if (mode === 'rebuild-fail' && cars.some((c) => c.head !== sha(c.pr))) {
        return { commit: '', merged: [], conflicts: cars.map((car) => ({ car, why: 'conflict on rebuild' })) };
      }
      return { commit: main + cars.map((c) => c.head).join(''), merged: [...cars], conflicts: [] };
    },
    check: async () => ({ verdict: 'green', detail: 'synthetic green', signature: '' }),
    verifyReceipt: async (car) => {
      verifyCalls++;
      if (mode === 'revalidation' && verifyCalls > PRS.length && car.pr === PRS[0]) {
        return { why: 'receipt missing during revalidation' };
      }
      if (mode === 'rebuild-fail' && verifyCalls > PRS.length && car.pr === PRS[0]) {
        return { head: sha(car.pr + 100_000), receipt: 'GREEN', reviewRequired: false };
      }
      if (mode === 'mid-land-verify' && verifyCalls > 2 * PRS.length && car.pr === PRS[1]) {
        return { why: 'receipt revoked before land' };
      }
      return { head: car.head, receipt: car.receipt, reviewRequired: false };
    },
    land: async (car) => {
      landCalls++;
      if (mode === 'stop-train' && landCalls === 1 && car.pr === PRS[0]) {
        return { landed: false, held: true, stopTrain: true, detail: 'held at merge' };
      }
      return { landed: true, detail: 'landed', mergeSha: sha(car.pr + 200_000) };
    },
  };
  const result = await serveQueue({
    queue,
    ledger,
    now: () => now,
    resolve: async (ns) => ({
      cars: ns.map((pr) => ({
        pr, head: sha(pr), files: [`src/ux-sim/bundle/${pr}.test.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN',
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-05474086EAF12B65E4EA-658-PROOF',
    title: 'Park or finish remaining bundle cars instead of batch requeue on land-phase interruption',
    async run(ctx) {
      const batchLimit = opsNumber('director-catch.yaml#batch', ctx.universeRoot);
      const modes: readonly Mode[] = ['revalidation', 'rebuild-fail', 'mid-land-verify', 'stop-train'];
      for (const mode of modes) {
        const { result, doneRow, batchAlerts } = await runCase(ctx.universeRoot, mode);
        ctx.recorder.event('case', {
          mode,
          landed: result.landed,
          parked: result.parked,
          requeued: result.requeued,
          doneRequeued: doneRow?.requeued,
          batchAlerts: batchAlerts.length,
        });
        const expectedLanded = mode === 'mid-land-verify'
          ? [PRS[0], ...PRS.slice(2)]
          : [...PRS.slice(1)];
        const expectedParked = mode === 'mid-land-verify' ? [PRS[1]] : [PRS[0]];
        const actualLanded = [...result.landed].sort((a, b) => a - b);
        const actualParked = [...result.parked].sort((a, b) => a - b);
        if (JSON.stringify(actualLanded) !== JSON.stringify([...expectedLanded].sort((a, b) => a - b))) {
          return simWorldFailure(
            `${mode}: unaffected GREEN cars land (${expectedLanded.length})`,
            `${mode}: landed=${JSON.stringify(actualLanded)}, expected=${JSON.stringify([...expectedLanded].sort((a, b) => a - b))}`,
          );
        }
        if (JSON.stringify(actualParked) !== JSON.stringify(expectedParked)) {
          return simWorldFailure(
            `${mode}: only affected car parked (${JSON.stringify(expectedParked)})`,
            `${mode}: parked=${JSON.stringify(actualParked)}, expected=${JSON.stringify(expectedParked)}`,
          );
        }
        const doneRequeued = Array.isArray(doneRow?.requeued) ? doneRow.requeued : null;
        if (!doneRequeued || new Set(doneRequeued).size > batchLimit) {
          return simWorldFailure(`train.serve-done requeued <= ${batchLimit}`, `${mode}: unexpected train.serve-done ${JSON.stringify(doneRow)}`);
        }
        if (batchAlerts.length !== 0) {
          return simWorldFailure('0 Batch requeue alerts', `${mode}: FED-AUDITOR emitted Batch requeue: ${JSON.stringify(batchAlerts)}`);
        }
      }
      ctx.recorder.event('simkit.metric', { tasks: modes.length, completed: modes.length, hints: 0 });
      return { ok: true };
    },
  },
];
