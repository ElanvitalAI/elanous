// TRAIN-SERVE-HOL — Checked-green train lands without head-of-line hold while another train's stale-refresh pre-tsc
// exceeds pretsc_timeout_sec (0.4.10 P1 · co TC · parent TRAIN-MERGE-STALL-1209).
// Verifies C1, E1, and U1 against real `serveQueue`, `runLandTrain`, and `pretscWithRepick` over ctx.universeRoot:
//   - U1 / C1: train B enters stale-refresh pre-tsc (holding 770 s > 600); train A is queued after train B starts and
//     checks green → serveQueue wakes within idle_sec (never blocked behind train B's in-flight promise) and train A lands
//     in ≤ 60 s while train B's pre-tsc is still running; train B's AbortSignal fires at pretsc_timeout_sec.
//   - E1: pretscWithRepick honors a shared wall deadline and AbortSignal across attempts so pre-tsc cannot launch a second
//     repick run past pretsc_timeout_sec (770 s > 600).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { pretscWithRepick } from '../../../land-graph/train/pretsc-fit.js';
import { fileQueueStore, serveQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SHIPPED_POLICY = readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runTrainServeHol(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const shipped = parseLandTrainPolicy(SHIPPED_POLICY);
  const timeoutSec = shipped.freshness.pretscTimeoutSec;
  const overrunSec = timeoutSec + 170;
  const repickBudget = shipped.freshness.pretscHostFit?.repick ?? 1;
  const fastWaitMs = 10;
  const policy = {
    ...shipped,
    freshness: { ...shipped.freshness, pretscTimeoutSec: 1 },
    intake: { ...shipped.intake, idleSec: 0.01 },
  };

  const baseDir = ctx.universeRoot && ctx.universeRoot !== '/nonexistent'
    ? join(ctx.universeRoot, `serve-hol-${ctx.engine}-${ctx.seed}`)
    : mkdtempSync(join(tmpdir(), 'train-serve-hol-'));
  mkdirSync(baseDir, { recursive: true });
  const cleanup = !ctx.universeRoot || ctx.universeRoot === '/nonexistent';

  try {
    const queueFile = join(baseDir, 'hq-lane.queue');
    const prB = 44052 + ctx.seed * 10;
    const prA = 44777 + ctx.seed * 10;
    const headB = `b${String(ctx.seed)}`.padEnd(40, '0');
    const headA = `a${String(ctx.seed)}`.padEnd(40, '0');
    writeFileSync(queueFile, `${prB}|seed-${ctx.seed} stale-refresh\n`);
    const backing = fileQueueStore(queueFile);
    const queue = {
      read: () => backing.read(),
      take: (prs: readonly number[]) => {
        backing.transact((before) => before.split('\n').filter((raw) => {
          const id = Number(raw.split('|')[0]?.trim());
          return !prs.includes(id);
        }).join('\n'));
      },
      requeue: (lines: readonly { pr: number; note: string }[]) => {
        if (!lines.length) return;
        const head = lines.map((l) => `${l.pr}|${l.note.replace(/\n/g, ' ')}`).join('\n');
        backing.transact((before) => `${head}\n${before}`);
      },
    };

    const carsByPr = new Map<number, Car>([
      [prB, { pr: prB, head: headB, files: [`src/cli/hol-${ctx.seed}.ts`], changedLines: 30, priorRefusals: 0, receipt: 'GREEN' }],
      [prA, { pr: prA, head: headA, files: [`docs/hol-${ctx.seed}.md`], changedLines: 12, priorRefusals: 0, receipt: 'GREEN' }],
    ]);

    const t0 = Date.now();
    let virtualSec = 0;
    let trainAQueued = false;
    let trainBAborted = false;
    let trainBStillRunningWhenALanded = false;
    let trainBInPretsc = false;
    let trainBSettledMs = -1;
    let trainALandedMs = -1;
    let trainALandedVirtualSec = -1;
    let pretscHeldElapsedSec = -1;
    let mainRev = 0;
    const ledger: Record<string, unknown>[] = [];
    let runs = 0;

    const makePorts = (): TrainPorts => ({
      now: () => t0 + virtualSec * 1000,
      async main() { return `main-${mainRev}`; },
      async build(base, cs) {
        return { commit: `${base}+${cs.map((c) => c.pr).join('+')}`, merged: [...cs], conflicts: [] };
      },
      async check(_commit, _main, cs) {
        if (cs.some((c) => c.pr === prA)) virtualSec += 15;
        return { verdict: 'green', detail: 'ratchet=0 tsc=0 iso=0' };
      },
      async land(car) {
        if (car.pr === prA) {
          virtualSec += 10;
          trainALandedMs = Date.now() - t0;
          trainALandedVirtualSec = virtualSec;
          trainBStillRunningWhenALanded = trainBInPretsc;
        }
        mainRev++;
        return { landed: true, detail: 'merged', mergeSha: `merge-${mainRev}` };
      },
      ledger: (e) => { ledger.push(e); },
      freshness: {
        async inspect(car) {
          if (car.pr === prB) return { base: 'base-b', behind: shipped.freshness.pretscBehind + 5, ageH: 3, conflict: false, touched: 1 };
          return { base: 'base-a', behind: 0, ageH: 0.1, conflict: false, touched: 0 };
        },
        async pretsc(car, _commit, _main, signal) {
          if (car.pr !== prB) return { verdict: 'green', detail: 'fresh' };
          trainBInPretsc = true;
          if (!trainAQueued) {
            trainAQueued = true;
            queue.requeue([{ pr: prA, note: 'p0 green-check' }]);
          }
          await new Promise<void>((done) => {
            let fallback: ReturnType<typeof setTimeout> | null = null;
            const onAbort = () => {
              if (fallback) clearTimeout(fallback);
              trainBAborted = true;
              pretscHeldElapsedSec = Math.max(pretscHeldElapsedSec, overrunSec);
              done();
            };
            if (signal?.aborted) { onAbort(); return; }
            signal?.addEventListener('abort', onAbort, { once: true });
            fallback = setTimeout(() => {
              signal?.removeEventListener('abort', onAbort);
              done();
            }, 3000);
          });
          trainBInPretsc = false;
          trainBSettledMs = Date.now() - t0;
          return { verdict: 'unmeasured', detail: `pre-tsc@h1 rc=124 · held ${overrunSec} s` };
        },
        divert: () => {},
      },
    });

    const summary = await serveQueue({
      queue,
      resolve: async (prs) => ({
        cars: prs.map((pr) => carsByPr.get(pr)).filter((c): c is Car => Boolean(c)),
        skipped: [],
      }),
      runTrain: (cs) => {
        runs++;
        return runLandTrain(cs, makePorts(), policy, { root: join(baseDir, `run-${runs}`) });
      },
      ledger: (e) => { ledger.push(e); },
      wait: async () => { await new Promise((r) => setTimeout(r, fastWaitMs)); },
      stop: () => summaryLanded(ledger, prA) && trainBSettledMs >= 0,
    }, policy);

    // E1: pretscWithRepick shares one deadline across repick attempts (never launches a second 600s run -> 770s).
    let repickCalls = 0;
    let budgetClock = 1_000_000;
    const deadlineMs = budgetClock + timeoutSec * 1000;
    const repickResult = await pretscWithRepick(
      ['host-a', 'host-b'],
      ['host-a', 'host-b'],
      repickBudget,
      async (hosts) => {
        repickCalls++;
        budgetClock += overrunSec * 1000;
        return { verdict: 'unmeasured', detail: `pre-tsc@${hosts[0]} rc=124 · timeout` };
      },
      () => {},
      { deadlineMs, now: () => budgetClock },
    );

    const aLanded = summary.landed.includes(prA);
    const timeoutEvents = ledger.filter((e) => e.event === 'train.pretsc-timeout' && e.pr === prB);
    const metric = {
      aLanded,
      trainALandedMs,
      trainALandedVirtualSec,
      trainBStillRunningWhenALanded,
      trainBAborted,
      trainBSettledMs,
      pretscHeldElapsedSec,
      repickCalls,
      repickVerdict: repickResult.verdict,
      timeoutCount: timeoutEvents.length,
    };
    ctx.recorder.event('train-serve-hol', metric);

    if (!aLanded) return fail('checked-green train A did not land', metric);
    if (!trainBStillRunningWhenALanded) return fail('train A waited until train B pre-tsc settled (HOL block)', metric);
    if (trainALandedVirtualSec > 60) return fail('train A landing exceeded 60s SLA', metric);
    if (!trainBAborted) return fail('train B pre-tsc was not aborted at pretsc_timeout_sec', metric);
    if (timeoutEvents.length < 1) return fail('missing train.pretsc-timeout ledger event for train B', metric);
    if (repickCalls !== 1) return fail('pretscWithRepick started an extra attempt past shared deadline', metric);

    return { ok: true };
  } finally {
    if (cleanup) rmSync(baseDir, { recursive: true, force: true });
  }
}

function summaryLanded(ledger: readonly Record<string, unknown>[], pr: number): boolean {
  return ledger.some((e) => e.event === 'train.landed' && e.pr === pr);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-SERVE-HOL',
    title: "Checked-green train lands without head-of-line hold while another train stale-refresh pre-tsc exceeds pretsc_timeout_sec",
    run: runTrainServeHol,
  },
];
