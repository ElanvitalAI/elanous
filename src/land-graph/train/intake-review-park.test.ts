// TRAIN-INTAKE-REVIEW-PARK (12-06 P0 · landings 2/h) — literal 12-06 scene: #43113 was skipped at intake on «review fail by
// gpt-6.1-terra on this head» (rev f0fdcef2, before #43103) and DROPPED from hq-lane.queue as a definitive skip. After #43103 the
// admission on the same head is «non-blocking · must 2 → FU», but nothing re-queued it (the lane re-appends only after a new head).
// Now a review hold stays a queue line, parked in memory, and is re-read every hold backoff · survives a train restart.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLandTrainPolicy } from './plan.js';
import { lastIntakeHolds, pickTrain, serveQueue, type ServeDeps } from './queue.js';
import type { TrainRunResult } from './body.js';
import type { Car } from './plan.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const H = 'd7034f4379be0c32f30ca10faac06524c5d7a783';
const result = (over: Partial<TrainRunResult>): TrainRunResult =>
  ({ status: 'done', path: [], runId: undefined, landed: [], refused: [], culprits: [], sentBack: [], deferred: [], trains: [], human: [], ...over }) as TrainRunResult;
const car = (pr: number): Car => ({ pr, head: H, files: [`src/x/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'r' });
const FAIL_WHY = 'review fail by gpt-6.1-terra on this head — blocks until a new PR-own diff clears (or a CROWN/OP waiver)';

function world(opts: { liftAfterTicks: number; security?: boolean }) {
  let lines = [{ pr: 43113, note: '' }, { pr: 43124, note: '' }];
  let t = 0; let ticks = 0; const events: Record<string, unknown>[] = []; const landed: number[] = [];
  // the admission: a FAIL on this head until the lift (a waiver row · the #43103 reader) — a security finding never lifts
  const blocked = (pr: number) => pr === 43113 && (opts.security || ticks < opts.liftAfterTicks);
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } } as ServeDeps['queue'],
    resolve: async (prs) => ({ cars: prs.filter((p) => !blocked(p)).map(car), skipped: prs.filter(blocked).map((pr) => ({ pr, why: FAIL_WHY, hold: { head: H } })) }),
    runTrain: async (cars) => { landed.push(...cars.map((c) => c.pr)); return result({ landed: cars.map((c) => ({ pr: c.pr, head: c.head, train: 1 })) }); },
    ledger: (e) => { events.push(e); },
    wait: async (ms) => { ticks++; t += ms; },
    now: () => t,
    stop: () => landed.includes(43113) || ticks > 80,
  };
  return { deps, events, landed, lines: () => lines };
}

describe('intake review hold: stays queued · parked · re-read every backoff', () => {
  test('#43113: FAIL at intake → parked (still a queue line) · the other PR lands · after the lift it lands on the SAME head', async () => {
    const w = world({ liftAfterTicks: 3 });
    await serveQueue(w.deps, policy);
    const parked = w.events.find((e) => e.event === 'train.parked');
    expect(parked).toMatchObject({ pr: 43113, head: H });
    expect(String(parked!.why)).toStartWith('review hold (queued):');
    expect(w.events.filter((e) => e.event === 'train.parked').length).toBe(1);            // parked once, not every pick
    expect(w.events.find((e) => e.event === 'train.unpark')).toMatchObject({ pr: 43113, head: H, why: 'review hold lifted' });
    expect(w.landed).toEqual([43124, 43113]);
    expect(w.lines()).toEqual([]);                                                       // no duplicate line left behind
  });
  test('a security FAIL stays parked (and queued) — never boards', async () => {
    const w = world({ liftAfterTicks: 0, security: true });
    await serveQueue(w.deps, policy);
    expect(w.landed).toEqual([43124]);
    expect(w.lines().map((l) => l.pr)).toEqual([43113]);                                  // a restart re-reads it
    expect(w.events.some((e) => e.event === 'train.unpark')).toBe(false);
  });
  test('pickTrain without a hold port keeps the old rule (definitive skip leaves the queue)', async () => {
    const w = world({ liftAfterTicks: 99 });
    await pickTrain(w.deps, policy, new Set(), new Set());
    expect(w.lines().map((l) => l.pr)).toEqual([]);
  });
});

// REVIEW-HOLD-PARK-DEDUPE (12-10 live): #44321 @c07734a72818 · #44630 @be5647b9f493 wrote a fresh `train.parked` at every serve
// restart / backoff re-read (01:06 · 01:17 · 01:47 · 02:16Z) on the same review-fail head → the landing audit ranked review-hold #1.
describe('the same review hold on the same head is parked once · re-reads are renews (also across a serve restart)', () => {
  const HOLD = `review hold (queued): ${FAIL_WHY}`;
  test('lastIntakeHolds: the last standing hold per PR · same-head unpark keeps it · new head / drop ends it', () => {
    const rows = [
      { event: 'train.parked', pr: 44321, head: H, why: HOLD },
      { event: 'train.unpark', pr: 44321, head: H, why: 'review hold lifted' },
      { event: 'train.parked', pr: 44630, head: 'b'.repeat(40), why: HOLD },
      { event: 'train.unpark', pr: 44630, head: 'c'.repeat(40), why: 'new identity' },
      { event: 'train.parked', pr: 1, head: H, why: 'hold: classify-red' },
      { event: 'train.parked', pr: 2, head: H, why: HOLD },
      { event: 'train.unpark-drop', pr: 2, why: 'state CLOSED' },
    ].map((r) => JSON.stringify(r)).join('\n') + '\nnot json\n';
    expect([...lastIntakeHolds(rows)]).toEqual([[44321, `${H}|${FAIL_WHY}`]]);
  });
  test('a serve restart seeded with the standing hold writes train.park-renew, not a second train.parked', async () => {
    const w = world({ liftAfterTicks: 0, security: true });
    await serveQueue({ ...w.deps, recentHolds: () => new Map([[43113, `${H}|${FAIL_WHY}`]]) }, policy);
    expect(w.events.filter((e) => e.event === 'train.parked')).toEqual([]);
    expect(w.events.find((e) => e.event === 'train.park-renew')).toMatchObject({ pr: 43113, head: H, why: HOLD });
    expect(w.lines().map((l) => l.pr)).toEqual([43113]);                                  // still queued · still held
  });
  test('a restart whose held PR moved to a new head parks it fresh (a new head is a new refusal)', async () => {
    const w = world({ liftAfterTicks: 0, security: true });
    await serveQueue({ ...w.deps, recentHolds: () => new Map([[43113, `${'e'.repeat(40)}|${FAIL_WHY}`]]) }, policy);
    expect(w.events.filter((e) => e.event === 'train.parked').map((e) => e.pr)).toEqual([43113]);
    expect(w.events.some((e) => e.event === 'train.park-renew')).toBe(false);
  });
});
