// PROMISE-KEPT-FEW-UNREAD-AT-ONCE — preserve FEW-UNREAD-AT-ONCE and prove the timeout cap through serveQueue.
import { readFileSync } from 'node:fs';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as previousScenarios } from './few-unread-at-once.js';
const POLICY = new URL('../../../../graphs/policies/land-train.yaml', import.meta.url);
const car = (pr: number): Car => ({ pr, head: String(pr).padStart(40, 'a'), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true });

async function timeoutCap(): Promise<{ max: number; started: number[]; landed: number[] }> {
  const policy = parseLandTrainPolicy(readFileSync(POLICY, 'utf8'));
  policy.intake.workers = 1;
  policy.intake.stallSec = 0.04;
  policy.intake.holdBackoffSec = 0;
  policy.train.maxCars = 5;
  const prs = Array.from({ length: 5 }, (_, i) => 9101 + i);
  const slow = new Set(prs);
  const head = new Map(prs.map(pr => [pr, String(pr).padStart(40, 'a')]));
  let lines: QueueLine[] = prs.map(pr => ({ pr, note: 'parked: merge conflict with main' }));
  let now = 1;
  let running = 0;
  let max = 0;
  let looks = 0;
  const started: number[] = [];
  const landed: number[] = [];
  const held = new Set<number>();

  await serveQueue({
    now: () => now,
    ledger: () => {},
    workers: () => 1,
    onStall: () => {},
    queue: {
      read: () => lines,
      take: picked => { lines = lines.filter(line => !picked.includes(line.pr)); },
      requeue: back => { lines.push(...back); },
      settle: (picked, back, allowed) => {
        if (!allowed()) return false;
        lines = [...lines.filter(line => !picked.includes(line.pr)), ...back];
        return true;
      },
    },
    recentTimedParks: () => new Map(prs.map(pr => [pr, { head: head.get(pr)!, why: 'merge conflict with main', until: 0 }])) ,
    resolve: async picked => {
      const one = picked.length === 1 && slow.has(picked[0]!) ? picked[0]! : undefined;
      if (one === undefined) return { cars: picked.map(car), skipped: [] };
      started.push(one);
      running++;
      max = Math.max(max, running);
      await new Promise<never>(() => {});
      running--;
      return { cars: [car(one)], skipped: [] };
    },
    runTrain: async train => {
      const result = emptyTrainResult();
      result.status = 'done';
      for (const c of train) {
        if (held.delete(c.pr)) result.sentBack.push({ pr: c.pr, why: 'merge conflict with main', park: { head: c.head, backoff: true } });
        else {
          landed.push(c.pr);
          result.landed.push({ pr: c.pr, head: c.head, train: 1 });
        }
      }
      return result;
    },
    wait: async () => {
      looks++;
      now += 600_000;
      await new Promise<void>(resolve => setTimeout(resolve, 1));
    },
    stop: () => started.length >= 5 || looks > 10,
  }, policy);
  return { max, started, landed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-FEW-UNREAD-AT-ONCE',
  title: 'The queue never starts a fifth single read while four timed-out reads remain pending',
  async run(ctx) {
    const previous = await previousScenarios[0]!.run(ctx);
    if (!previous.ok) return previous;
    const timeout = await timeoutCap();
    ctx.recorder.event('promise-kept-few-unread-at-once', {
      universeRoot: ctx.universeRoot,
      maxSingleReads: timeout.max,
      started: timeout.started.length,
      landed: timeout.landed.length,
    });
    if (timeout.max > 4) return simWorldFailure(String(timeout.max), 'at most four single reads run at the same time');
    if (timeout.started.length !== 4) return simWorldFailure(String(timeout.started.length), 'four pending reads get their turn before the next look');
    return { ok: true };
  },
}];
