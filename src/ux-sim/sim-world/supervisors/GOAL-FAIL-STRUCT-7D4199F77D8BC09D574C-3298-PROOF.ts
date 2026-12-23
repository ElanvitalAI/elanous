// GOAL-FAIL-STRUCT-7D4199F77D8BC09D574C-3298-PROOF — cell 7D4199F77D8BC09D574C-3298 (x3 «busy-files»
// escalation). A plain (non-drill) train run had NO deadline: the AbortController was drill-only, so one
// never-settling await held busyFiles forever and every later pick deferred every overlapping PR as
// busy-files (the stall watchdog skips ticks with a train in flight by design). The repair
// (TRAIN-SERVE-RUN-DEADLINE) arms every run: a drill keeps its drain budget, a plain run gets
// intake.run_deadline_sec — the first fire aborts (the run body honours the signal at its gates), and a
// run that ignores even the abort is force-collected one budget later with the exact crash-path
// bookkeeping (giveBack every car, release every held file), so the next pick can board the overlapping
// car again. C1: with the deadline on, a dead run is force-collected and a second run starts (the file
// freed); with the deadline off, nothing fires inside the same window and the file stays held (the old
// behaviour). E1 (in the .sim test, a fresh subprocess against a mutated COPY of queue.ts): restoring
// the pre-repair drill-only controller removes the deadline entirely — no abort, no force-collect, the
// overlapping car never boards; the un-mutated queue.ts runs first as the baseline (force-collect fires),
// so a harness leak cannot masquerade as the mutation.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import * as queueModule from '../../../land-graph/train/queue.js';
import type { TrainRunResult } from '../../../land-graph/train/body.js';
import type { QueueLine, ServeDeps } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const SCENE_ID = 'GOAL-FAIL-STRUCT-7D4199F77D8BC09D574C-3298-PROOF';

// Mutation anchors on the repaired queue.ts (worktree source is never touched — E1 patches a COPY).
export const CONTROLLER_ANCHOR = 'const controller = new AbortController();';
export const PLAIN_ARM_ANCHOR = 'else if (runDeadlineSec) deadline = setTimeout(plainTick, runDeadlineSec * 1000);';
// The exact pre-repair controller line — the mutation restores the drill-only controller (no plain deadline).
export const PRE_REPAIR_CONTROLLER = 'const controller = lease?.drillDrainMs === undefined ? undefined : new AbortController();';

const car = (pr: number, ...files: string[]): Car => ({ pr, head: pr.toString(16).padStart(40, 'a'), files, changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true });

/** Minimal TrainRunResult-shaped fixture for the scene's fake runs (provenance: cell
 *  FAIL-STRUCT-7D4199F77D8BC09D574C-3298) — shape mirrors src/land-graph/train/body.ts TrainRunResult;
 *  empty arrays satisfy serveQueue's .then reader. Module scope on purpose: runTrain calls it as a bare
 *  identifier, and queue.ts neither exports nor defines such a helper, so it can never come from
 *  queueModule (nor from the E1 mutated copy — the scene owns it in both worlds). */
const emptyTrainResult = (): TrainRunResult => ({
  status: 'done', path: [], runId: undefined,
  landed: [], refused: [], culprits: [], sentBack: [], deferred: [],
  trains: [], human: [], adjustments: [], speculation: { started: 0, kept: 0, discarded: 0 },
  kpis: {} as TrainRunResult['kpis'],
});

export interface DeadRunSeen { order: string[]; events: Record<string, unknown>[]; requeues: number[]; settled: boolean }

/** Drive the REAL serveQueue against a truly never-settling train run: #1 (src/x.ts) + #2 (src/y.ts)
 *  board and their first run NEVER resolves (no timer anywhere — the exact production hang shape; a
 *  pending timer-less promise cannot keep the process alive). The assertion window is 3.5s; once it
 *  closes the scene's wait() parks the tick loop on a timer-less promise too, and the scene itself
 *  returns at windowMs+1.2s. `settled` therefore means: the loop exited on its own (the deadline
 *  world) vs still parked (the forever-hold world). Any LATER run that re-boards #1 settles normally
 *  (the transient class). #3 (src/x.ts) waits in the queue, so the re-boarding proves the held file
 *  was released. Pure in-memory — no fixtures on disk. */
export async function deadRunScene(
  policy: LandTrainPolicy,
  opts?: { windowMs?: number; queueMod?: Pick<typeof queueModule, 'serveQueue' | 'parseQueue'> },
): Promise<DeadRunSeen> {
  const { serveQueue, parseQueue } = opts?.queueMod ?? queueModule;
  const windowMs = opts?.windowMs ?? 3500; // wider than two 1s budgets, narrower than the 6s self-settle
  policy = { ...policy, train: { ...policy.train, minCars: 1, maxCars: 2 }, intake: { ...policy.intake, idleSec: 0.05 } }; // scene-only composition/tick budgets — cap 2 keeps #3 off the first train so its later boarding IS the release proof; the live policy keeps min_cars 6 · max_cars 8 · idle_sec 30
  const cars = [car(1, 'src/x.ts'), car(2, 'src/y.ts'), car(3, 'src/x.ts')];
  let lines: QueueLine[] = parseQueue('1\n2\n3');
  const events: Record<string, unknown>[] = [];
  const order: string[] = [];
  const requeues: number[] = [];
  const started = Date.now();
  let deadArmed = true;
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (prs) => { lines = lines.filter(({ pr }) => !prs.includes(pr)); }, requeue: (queued) => { for (const l of queued) requeues.push(l.pr); } },
    resolve: async (prs) => ({ cars: cars.filter(({ pr }) => prs.includes(pr)), skipped: [] }),
    ledger: (e) => { events.push(e); },
    // (the empty-result helper is module-scope — see emptyTrainResult above; ServeDeps has no such field)
    runTrain: async (train) => {
      const name = train.map((c) => c.pr).join(',');
      order.push(`start ${name}`);
      const settle = Promise.withResolvers<ReturnType<typeof emptyTrainResult>>();
      if (train.some((c) => c.pr === 1) && deadArmed) {
        deadArmed = false;
        // never settles — no timer anywhere. A pending timer-less promise cannot keep the process
        // alive, and the scene's bounded return (windowMs+1.2s) owns the exit; inside the window this
        // is indistinguishable from the production forever-hang the deadline must break.
      } else {
        const res = emptyTrainResult(); res.status = 'done';
        res.landed.push(...train.map((c) => ({ pr: c.pr, head: c.head, train: 1 })));
        order.push(`end ${name}`);
        settle.resolve(res);
      }
      return settle.promise;
    },
    wait: async (ms: number) => {
      // Before the window closes: a real (tiny) sleep. After it: park the tick loop on a timer-less
      // never-promise — the loop must not keep spinning (or holding timers) once assertions are due;
      // `settled` (loopExited) then separates the terminating deadline world from the parked forever-hold.
      if (Date.now() - started >= windowMs) await new Promise<never>(() => {});
      else await new Promise((r) => setTimeout(r, Math.max(1, ms)));
    },
    stop: () => Date.now() - started >= windowMs,
  };
  // Bounded harness: the deadline world's loop exits itself at stop(); the forever-hold world parks and
  // never returns — the scene returns at windowMs+1.2s either way. loopExited is the `settled` signal.
  let loopExited = false;
  const loop = serveQueue(deps, policy).then(() => { loopExited = true; });
  loop.catch(() => {});
  await new Promise((r) => setTimeout(r, windowMs + 1200));
  return { order, events, requeues, settled: loopExited };
}

const counts = (r: DeadRunSeen) => ({
  starts: r.order.filter((o) => o.startsWith('start')).length,
  ends: r.order.filter((o) => o.startsWith('end')).length,
  abort: r.events.filter((e) => e.event === 'train.run-deadline-abort').length,
  force: r.events.filter((e) => e.event === 'train.run-deadline-force').length,
  requeues: r.requeues,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE_ID,
  title: 'A never-settling plain train run is force-collected at intake.run_deadline_sec and its files re-board; deadline off = the old hold',
  async run(ctx) {
    // Policy values stay in graphs/policies/land-train.yaml — the scene derives its budgets by replacing
    // the key inside the yaml STRING (fixture budgets for the scene only; the real value stays 3600).
    const yaml = readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'); // 출처: #3298 — 칸 FAIL-STRUCT-7D4199F77D8BC09D574C-3298 · 정책값은 graphs/policies/land-train.yaml 소유(코드 상수 아님)
    const live = parseLandTrainPolicy(yaml);
    const on = parseLandTrainPolicy(yaml.replace('run_deadline_sec: ' + String(live.intake.runDeadlineSec), 'run_deadline_sec: 1'));
    const off = parseLandTrainPolicy(yaml.replace('run_deadline_sec: ' + String(live.intake.runDeadlineSec), 'run_deadline_sec: 0'));
    const liveDeadline = live.intake.runDeadlineSec ?? 0;
    if (liveDeadline <= 0 || on.intake.runDeadlineSec === undefined || off.intake.runDeadlineSec !== undefined)
      return { ok: false, reason: 'the real land-train policy carries no usable run_deadline_sec (or the off-arm parse kept it)', diff: String(live.intake.runDeadlineSec) };
    const onRun = await deadRunScene(on);
    const offRun = await deadRunScene(off);
    ctx.recorder.event('train-3298.deadline', { on: counts(onRun), off: counts(offRun) });
    const abortIdx = onRun.events.findIndex((e) => e.event === 'train.run-deadline-abort');
    const forceIdx = onRun.events.findIndex((e) => e.event === 'train.run-deadline-force');
    const forceCars = (onRun.events[forceIdx] as { cars?: number[] } | undefined)?.cars?.join(',') ?? '';
    const ok = liveDeadline > 0
      && abortIdx >= 0 && forceIdx > abortIdx
      && forceCars === '1,2'
      && counts(onRun).starts >= 2 && counts(onRun).ends >= 1
      && onRun.order.includes('start 3') && onRun.settled
      && onRun.requeues.includes(1) && onRun.requeues.includes(2)
      && counts(offRun).abort === 0 && counts(offRun).force === 0
      && counts(offRun).starts === 1 && !offRun.settled; // off: still parked at return — the forever-hold never lets the loop terminate
    if (!ok) return { ok: false, reason: 'TRAIN-SERVE-RUN-DEADLINE: the dead run was not force-collected / the freed file did not re-board (or the off-arm fired inside the window)', diff: JSON.stringify({ on: counts(onRun), off: counts(offRun) }) };
    return { ok: true };
  },
}];
