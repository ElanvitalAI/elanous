// TRAIN-REVIEW-READBACK-EARLY (12-07 00:3x P0 · lands 3/h) — literal scene: #43156 parked «security-4 review gave no verdict (review
// requested from REVIEW-LOOP)» 15:24:39Z until 15:34:39Z · REVIEW-LOOP's terra review returned 15:30:10Z and was settled (triage file)
// on its next tick · the car still sat out the whole 600 s backoff. Every security-4 car paid one extra backoff on top of the review.
// Now: a backoff hold whose head has a settled review on the ONE review ledger is due at once — once per head (a car held again waits
// the normal backoff · no hot re-board loop). Unsettled (reviewed nothing · still running · untriaged FAIL) keeps the backoff.
// No shadow mode: the port is live in `eln land train serve`.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLandTrainPolicy } from './plan.js';
import { serveQueue, type ServeDeps } from './queue.js';
import type { TrainRunResult } from './body.js';
import type { Car } from './plan.js';
import { reviewSettledOn } from './review-dispatch.js';
import { projectReviewLedger } from '../../kit/stage-ledger/review.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const H = 'd86a1cd0d2b1e48bdb45964edd7acd80301ab4a5';
const car: Car = { pr: 43156, head: H, files: ['src/kit/fleet-conductor/index.ts'], changedLines: 1, priorRefusals: 0, receipt: 'r' };
const result = (over: Partial<TrainRunResult>): TrainRunResult =>
  ({ status: 'done', path: [], runId: undefined, landed: [], refused: [], culprits: [], sentBack: [], deferred: [], trains: [], human: [], ...over }) as TrainRunResult;
const HOLD = 'hold: security-4 review gave no verdict (review requested from REVIEW-LOOP (one per head · its slot cap) — read back next backoff)';

function world(o: { settleAtMs: number | null; port: boolean; holdsBeforeClear?: number; newHead?: string; sameIdentity?: boolean }) {
  let lines = [{ pr: 43156, note: '' }];
  let t = 0; let runs = 0; const events: Record<string, unknown>[] = []; const landed: { pr: number; at: number }[] = [];
  const holds = o.holdsBeforeClear ?? 1;
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } } as ServeDeps['queue'],
    resolve: async (prs) => ({ cars: prs.map(() => ({ ...car, head: runs > 0 && o.newHead ? o.newHead : H })), skipped: [] }),
    runTrain: async () => {
      runs++;
      if (runs <= holds) return result({ sentBack: [{ pr: 43156, why: HOLD, park: { head: runs > 1 && o.newHead ? o.newHead : H, backoff: true, transport: true } }] });
      landed.push({ pr: 43156, at: t }); return result({ landed: [{ pr: 43156, head: H, train: 1 }] });
    },
    ledger: (e) => { events.push(e); },
    wait: async (ms) => { t += ms; },
    now: () => t,
    stop: () => landed.length > 0 || t > 3 * policy.intake.holdBackoffSec * 1000,
    ...(o.port ? { reviewSettled: () => o.settleAtMs !== null && t >= o.settleAtMs } : {}),
    ...(o.sameIdentity !== undefined ? { sameIdentity: () => o.sameIdentity! } : {}),
  };
  return { deps, events, landed, runs: () => runs };
}

describe('land train: a settled review unparks its held car before the backoff', () => {
  test('#43156: review settled 6 min after the hold → boards then, not at 10 min', async () => {
    const settleAt = 6 * 60_000;
    const w = world({ settleAtMs: settleAt, port: true });
    await serveQueue(w.deps, policy);
    expect(w.events.find((e) => e.event === 'train.unpark')).toMatchObject({ pr: 43156, head: H, why: 'review settled' });
    expect(w.landed).toHaveLength(1);
    expect(w.landed[0]!.at).toBeLessThan(policy.intake.holdBackoffSec * 1000); // 출처: #43181 graphs/policies/land-train.yaml intake.hold_backoff_sec (the shipped backoff)
    expect(w.landed[0]!.at).toBeGreaterThanOrEqual(settleAt);
  });
  test('no settled review → the backoff rules (unchanged)', async () => {
    const w = world({ settleAtMs: null, port: true });
    await serveQueue(w.deps, policy);
    expect(w.events.find((e) => e.event === 'train.unpark')).toMatchObject({ why: 'backoff' });
    expect(w.landed[0]!.at).toBeGreaterThanOrEqual(policy.intake.holdBackoffSec * 1000); // 출처: #43181 graphs/policies/land-train.yaml intake.hold_backoff_sec (the shipped backoff)
  });
  test('no port (sims · old wiring) → the backoff rules', async () => {
    const w = world({ settleAtMs: 0, port: false });
    await serveQueue(w.deps, policy);
    expect(w.landed[0]!.at).toBeGreaterThanOrEqual(policy.intake.holdBackoffSec * 1000); // 출처: #43181 graphs/policies/land-train.yaml intake.hold_backoff_sec (the shipped backoff)
  });
  test('same identity across heads consumes early readback only once', async () => {
    const w = world({ settleAtMs: 0, port: true, holdsBeforeClear: 2, newHead: 'f'.repeat(40), sameIdentity: true });
    await serveQueue(w.deps, policy);
    expect(w.events.filter(e => e.event === 'train.unpark').map(e => e.why)).toEqual(['review settled', 'backoff']);
    expect(w.runs()).toBe(3);
  });
  test('unmeasured identity does not suppress new-head unpark', async () => {
    const w = world({ settleAtMs: null, port: true, newHead: 'f'.repeat(40), sameIdentity: false });
    await serveQueue(w.deps, policy);
    expect(w.events.find(e => e.event === 'train.unpark')?.why).toBe('new head');
  });
  test('held again on the same settled head → once per head: the second hold waits the full backoff (no hot loop)', async () => {
    const w = world({ settleAtMs: 0, port: true, holdsBeforeClear: 2 });
    await serveQueue(w.deps, policy);
    const unparks = w.events.filter((e) => e.event === 'train.unpark').map((e) => e.why);
    expect(unparks).toEqual(['review settled', 'backoff']);
    expect(w.runs()).toBe(3);
  });
});

describe('reviewSettledOn — the ONE review ledger decides «settled»', () => {
  const row = (phase: string, meta: Record<string, unknown>, at: string) => ({ schema: 'stage-ledger/1', stage: 'review', id: 'r1', phase, at, actor: 'X', path: 'other', subject: `43156@${H}`, meta: { pr: 43156, head: H, ...meta } });
  const proj = (rows: ReturnType<typeof row>[]) => projectReviewLedger(rows as never);
  const ask = row('request', { state: 'requested', via: 'land-train' }, '2026-12-06T15:24:39Z');
  test('requested / running → not settled', () => {
    expect(reviewSettledOn(proj([ask]), 43156, H)).toBe(false);
    expect(reviewSettledOn(proj([ask, row('exec', { state: 'running', via: 'review-loop', reviewer: 'terra' }, '2026-12-06T15:24:40Z')]), 43156, H)).toBe(false);
  });
  test('the door\'s FAIL row (via review-loop, as the loop-spawned door writes it · mustFix kept) → not settled · the settle row → settled', () => {
    const door = row('result', { state: 'result', via: 'review-loop', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['a non-security finding'] }, '2026-12-06T15:30:10Z');
    expect(reviewSettledOn(proj([ask, door]), 43156, H)).toBe(false);
    const settle = row('result', { state: 'result', via: 'review-loop', reviewed: true, verdict: 'fail', disposition: 'clear', must: [], securityFindings: [] }, '2026-12-06T15:36:00Z');
    expect(reviewSettledOn(proj([ask, door, settle]), 43156, H)).toBe(true);
    const sec = row('result', { state: 'result', via: 'review-loop', reviewed: true, verdict: 'fail', disposition: 'author-card', must: ['security'], securityFindings: ['security'] }, '2026-12-06T15:37:00Z');
    expect(reviewSettledOn(proj([ask, door, sec]), 43156, H)).toBe(false);
  });
  test('a consumed row (via rewritten to land-graph) keeps a settled result settled', () => {
    const settle = row('result', { state: 'result', via: 'review-loop', reviewed: true, verdict: 'fail', disposition: 'clear', must: [], securityFindings: [] }, '2026-12-06T15:36:00Z');
    const consumed = row('consume', { state: 'consumed', via: 'land-graph', consumer: 'land' }, '2026-12-06T15:37:00Z');
    expect(reviewSettledOn(proj([ask, settle, consumed]), 43156, H)).toBe(true);
  });
  test('a clearing PASS/WARN from any door → settled · a result that reviewed nothing → not', () => {
    expect(reviewSettledOn(proj([ask, row('result', { state: 'result', via: 'self-review', reviewed: true, verdict: 'warn' }, '2026-12-06T15:30:10Z')]), 43156, H)).toBe(true);
    expect(reviewSettledOn(proj([ask, row('result', { state: 'result', via: 'review-loop', reviewed: false, failureReason: 'failed: waiver-needed' }, '2026-12-06T15:30:10Z')]), 43156, H)).toBe(false);
  });
  test('another head never counts', () => {
    const other = row('result', { state: 'result', via: 'review-loop', reviewed: true, verdict: 'pass' }, '2026-12-06T15:30:10Z');
    expect(reviewSettledOn(proj([ask, other]), 43156, 'ffff1cd0d2b1e48bdb45964edd7acd80301ab4a5')).toBe(false);
  });
});
