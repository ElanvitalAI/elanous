// TRAIN-REVIEW-SELF-DISPATCH — sim scenes (no shadow mode: these scenes, then live). The train asks through the ONE review ledger
// (dispatchTrainReview) · REVIEW-LOOP reads the ask (trainRequestWaits) and plans inside its slot cap (planReviewTick).
import { describe, expect, test } from 'bun:test';
import { dispatchTrainReview, trainReviewVerdict, type TrainReviewDispatch } from './review-dispatch.js';
import { REVIEWER_SUPPLY_EMPTY } from './body.js';
import { emptyReviewLoopState, planReviewTick, reviewLoopPolicy, runKey, trainRequestWaits, type ReviewLoopState, type RunState } from '../../kit/review-loop/index.js';
import {
  assignReview, loadReviewStagePolicy, memoryReviewLedgerStore, projectReviewLedger, recordReviewResult, startReviewRun, type ReviewIo,
} from '../../kit/stage-ledger/review.js';

import { loadCard } from '../../loop-agent/card.js';

const namedPolicies = loadCard('review-loop').policies!;
const policy = reviewLoopPolicy(name => Number(namedPolicies[name]));
const H = 'b'.repeat(40); const H2 = 'c'.repeat(40);
const T0 = new Date('2027-01-01T00:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const mkIo = () => { const store = memoryReviewLedgerStore(); const io: ReviewIo = { store, policy: loadReviewStagePolicy().policy!, pidAlive: () => true }; return { io, store }; };
const waitsOf = (io: ReviewIo, now: Date) => { const r = io.store.read(); if (!r.ok) throw new Error('read'); return trainRequestWaits(projectReviewLedger(r.rows), now.getTime(), policy.trainRequestMaxAgeMin); };
const pick = () => ({ reviewer: 'terra' as const, line: 'terra' });
const plan = (io: ReviewIo, now: Date, o: { free: number | null; state?: ReviewLoopState; runStates?: Map<string, RunState>; overCap?: (pr: number, head: string) => string | null; hasResult?: boolean }) =>
  planReviewTick({ now, waits: waitsOf(io, now), state: o.state ?? emptyReviewLoopState(), runStates: o.runStates ?? new Map(), hasResult: () => o.hasResult ?? false,
    free: o.free, decide: pick, policy, ...(o.overCap ? { overCap: o.overCap } : {}) });

describe('TRAIN-REVIEW-SELF-DISPATCH', () => {
  test('head with no review → exactly one dispatch → result → the train reads it', () => {
    const { io, store } = mkIo();
    expect(dispatchTrainReview(io, 43101, H, at(0)).state).toBe('asked');
    const p = plan(io, at(1), { free: 2 });
    expect(p.steps.filter(s => s.action === 'review').map(s => s.target)).toEqual([runKey(43101, H)]);
    assignReview(io, { pr: 43101, head: H, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', slotToken: 't', attempt: 1 }, at(1));
    startReviewRun(io, { pr: 43101, head: H, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', slotToken: 't', pid: 4242, attempt: 1 }, at(1));
    const rows = store.rows.length;
    // the next backoff: in flight → no new row, and the loop (run busy) plans no second review
    expect(dispatchTrainReview(io, 43101, H, at(5)).state).toBe('in-flight');
    expect(store.rows.length).toBe(rows);
    const st = { ...emptyReviewLoopState(), runs: [{ pr: 43101, head: H, reviewer: 'terra' as const, token: 't', pid: 4242, startedAt: at(1).toISOString(), attempt: 1, log: '/dev/null' }] };
    expect(plan(io, at(5), { free: 2, state: st, runStates: new Map([[runKey(43101, H), 'running']]) }).steps).toEqual([]);
    recordReviewResult(io, { pr: 43101, head: H, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', reviewed: true, verdict: 'PASS', disposition: 'clear', must: [], edge: [], rejected: [], securityFindings: [] }, at(8));
    const back = dispatchTrainReview(io, 43101, H, at(11));
    expect(back.state).toBe('result');
    expect(store.rows.length).toBe(rows + 1); // only the result row — the train's re-read wrote nothing
    expect(waitsOf(io, at(11))).toEqual([]); // a reviewed head is never served again
  });

  test('same head asked again → no second request row · a new head supersedes the old ask', () => {
    const { io, store } = mkIo();
    dispatchTrainReview(io, 43083, H, at(0));
    const n = store.rows.length;
    expect(dispatchTrainReview(io, 43083, H, at(10)).state).toBe('queued');
    expect(store.rows.length).toBe(n);
    dispatchTrainReview(io, 43083, H2, at(20));
    expect(waitsOf(io, at(21)).map(w => w.head)).toEqual([H2]);
  });

  test('cap reached → no dispatch this tick · the next tick with a free slot dispatches', () => {
    const { io } = mkIo();
    dispatchTrainReview(io, 1, H, at(0)); dispatchTrainReview(io, 2, H, at(0)); dispatchTrainReview(io, 3, H, at(0));
    const full = plan(io, at(1), { free: 0 });
    expect(full.steps).toEqual([]); expect(full.waiting).toBe(3);
    const one = plan(io, at(6), { free: 1 });
    expect(one.steps.filter(s => s.action === 'review').length).toBe(1);
    expect(plan(io, at(6), { free: null }).steps).toEqual([]); // cap unknown → fail closed
  });

  test('over-cap without an OP grant → one OP line, no dispatch · noted head → no second line', () => {
    const { io } = mkIo();
    dispatchTrainReview(io, 43101, H, at(0));
    const over = (pr: number) => pr === 43101 ? 'r5 리뷰 상한 초과 · OP 허용 목록 밖' : null;
    const p = plan(io, at(1), { free: 4, overCap: over });
    expect(p.steps.map(s => s.action)).toEqual(['over-cap-note']);
    const noted = { ...emptyReviewLoopState(), overCapNoted: [runKey(43101, H)] };
    expect(plan(io, at(6), { free: 4, overCap: over, state: noted }).steps).toEqual([]);
    // OP allow-lists the PR → the door would run → dispatched
    expect(plan(io, at(11), { free: 4, overCap: () => null, state: noted }).steps.map(s => s.action)).toEqual(['review']);
  });

  test('an exhausted head resumes only after the train records a newer ask', () => {
    const { io } = mkIo();
    dispatchTrainReview(io, 7, H, at(0));
    recordReviewResult(io, { pr: 7, head: H, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', reviewed: false, verdict: null, failed: true, failureReason: 'failed: no-verdict-line' }, at(5));
    const again = dispatchTrainReview(io, 7, H, at(10));
    expect(again.state).toBe('no-verdict');
    expect(again.line).toContain('failed: no-verdict-line');
    expect(plan(io, at(11), { free: 2 }).steps.map(s => s.action)).toEqual(['review']);
    const target = runKey(7, H);
    const spent = { ...emptyReviewLoopState(), retries: { [target]: policy.retryMax + 1 },
      retryFailedAt: { [target]: at(10).toISOString() } }; // 출처: #43764 the same-time ask cannot clear exhaustion
    expect(plan(io, at(11), { free: 2, state: spent }).steps.filter(s => s.action === 'review')).toEqual([]);
    dispatchTrainReview(io, 7, H, at(12), { refreshAfterMs: 60_000 }); // 출처: #43764 refresh after one minute
    expect(plan(io, at(12), { free: 2, state: spent }).steps.map(s => s.action)).toEqual(['review']); // 출처: #43764 same-head ask newer than exhaustion
  });

  test('a stale ask (older than train_request_max_age_min) is not served', () => {
    const { io } = mkIo();
    dispatchTrainReview(io, 9, H, at(0));
    expect(waitsOf(io, at(721))).toEqual([]);
  });

  test('no ledger → unwritable, said out loud', () => {
    expect(dispatchTrainReview(null, 1, H).state).toBe('unwritable');
  });

  test('no reviewer in any tier → the ask is still written · REVIEW-LOOP cards/waits (the hold names the supply)', () => {
    const { io, store } = mkIo();
    const recorded: TrainReviewDispatch[] = [];
    const r = trainReviewVerdict({
      admission: { admit: false, cls: 'review-required', why: 'pregate security=REVIEW_REQUIRED (3 candidates) · no clearing review' },
      terra: null, supplyEmpty: 'reviewer=none · terra blocked · claude-acp blocked · grok over cap',
      dispatch: () => dispatchTrainReview(io, 43150, H, at(0)), record: d => recorded.push(d),
    });
    expect(store.rows.length).toBe(1);
    expect(recorded.map(d => d.state)).toEqual(['asked']);
    expect(r.verdict).toBe('none');
    expect(r.findings[0]!.startsWith(`${REVIEWER_SUPPLY_EMPTY}:`)).toBe(true);
    // the loop sees the head: no reviewer → no waiver card, stays held/waiting
    const p = planReviewTick({ now: at(1), waits: waitsOf(io, at(1)), state: emptyReviewLoopState(), runStates: new Map(), hasResult: () => false, free: 4,
      decide: () => ({ reviewer: null, line: 'reviewer=none' }), policy });
    expect(p.steps.map(s => s.action)).toEqual([]);
    expect(p.waiting).toBe(1);
    expect(p.held.map(h => h.pr)).toEqual([43150]);
  });

  test('wiring: a clearing admission → PASS, no ask · a FAIL admission → FAIL, no ask · unreadable PR → none, no ask', () => {
    let asked = 0;
    const base = { terra: null, supplyEmpty: null, dispatch: () => { asked += 1; return { state: 'asked' as const, line: 'x' }; }, record: () => {} };
    expect(trainReviewVerdict({ ...base, admission: { admit: true, why: 'clear', via: 'clear' } }).verdict).toBe('PASS');
    expect(trainReviewVerdict({ ...base, admission: { admit: false, cls: 'review-fail', why: 'FAIL on this head' } }).verdict).toBe('FAIL');
    expect(trainReviewVerdict({ ...base, admission: null }).verdict).toBe('none');
    expect(asked).toBe(0);
  });

  test('ask order: an OLDER head\'s late result never hides the train\'s newer ask', () => {
    const { io } = mkIo();
    dispatchTrainReview(io, 43200, H, at(0));
    startReviewRun(io, { pr: 43200, head: H, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', slotToken: 't', pid: 1, attempt: 1 }, at(1));
    dispatchTrainReview(io, 43200, H2, at(5)); // the author pushed — the train asks for the new head
    recordReviewResult(io, { pr: 43200, head: H, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', reviewed: false, verdict: null, failed: true, failureReason: 'failed: late' }, at(9));
    expect(waitsOf(io, at(10)).map(w => w.head)).toEqual([H2]);
  });

  test('a held head first asked > train_request_max_age_min ago stays served — every backoff ask past the refresh window re-registers', () => {
    const { io, store } = mkIo();
    const backoff = 10 * 60_000;
    dispatchTrainReview(io, 43201, H, at(0), { refreshAfterMs: backoff });
    const n = store.rows.length;
    expect(dispatchTrainReview(io, 43201, H, at(5), { refreshAfterMs: backoff }).state).toBe('queued'); // inside the window: no row
    expect(store.rows.length).toBe(n);
    for (let m = 10; m <= 800; m += 10) dispatchTrainReview(io, 43201, H, at(m), { refreshAfterMs: backoff });
    expect(waitsOf(io, at(801)).map(w => w.pr)).toEqual([43201]);
    expect(store.rows.length).toBe(n + 80); // one refresh row per backoff, no more
    // nobody holds it any more (no ask) → dropped after the age gate
    expect(waitsOf(io, at(800 + 721))).toEqual([]);
  });
});
