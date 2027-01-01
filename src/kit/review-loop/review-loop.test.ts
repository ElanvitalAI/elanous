// kit/review-loop — literal expectations (OPS-RULES 11 · independent of the product's own constants).
import { describe, expect, test } from 'bun:test';
import { ranOutOfTime } from '../review-mix/index.js';
import { chargeSameHeadRun, countsSameHeadRun, rekeyStaleWaits, failureReasonFromLog, lastReviewPlacementFromLog, refusalFromLog, refusalWantsFull, overloadedNow, pickReviewer, planReviewTick, reviewWaitsFromLedger, runState, triageReview, emptyReviewLoopState, type ReviewLoopPolicy, type RunRow } from './index.js';
import type { ReviewDecision } from '../review-mix/index.js';

const policy: ReviewLoopPolicy = { overloadStreakMax: 2, overloadCoolMin: 30, noResultMin: 15, retryMax: 1, retryExpireMin: 60, sameHeadRunMax: 3, reviewWaitingMax: 0, trainRequestMaxAgeMin: 720 }; // 출처: #43764 synthetic review-loop policies
const H = 'a'.repeat(40);
// A decision shaped as decideReviewer builds it for a two-reviewer mix with grok as the one when_blocked fallback.
const dec = (pr: number, primary: 'terra' | 'claude-acp', blocked: ReviewDecision['blocked'] = {}): ReviewDecision => {
  const weighted = ([primary, primary === 'terra' ? 'claude-acp' : 'terra'] as const).filter(r => !blocked[r]);
  const fb = blocked.grok ? [] : ['grok' as const];
  return { pr, primary, reviewer: null, order: weighted.length ? [...weighted] : fb, fallback: weighted.length ? fb : [], blocked, claudeAccount: null, env: {}, slot: 0, total: 2, fingerprint: '', line: '' };
};

describe('review-loop kit', () => {
  test('waits = the latest decision per PR is review-required · oldest first', () => {
    const rows = [
      { at: '2027-01-01T00:00:00Z', pr: 7, head: H, event: 'decision', cls: 'review-required' },
      { at: '2027-01-01T00:01:00Z', pr: 8, head: H, event: 'decision', cls: 'review-required' },
      { at: '2027-01-01T00:02:00Z', pr: 7, head: H, event: 'decision', cls: 'review-required' },
      { at: '2027-01-01T00:03:00Z', pr: 8, head: H, event: 'decision', cls: 'no-receipt' },
      { at: '2027-01-01T00:04:00Z', pr: 9, head: H, event: 'card', cls: 'review-required' },
    ];
    expect(reviewWaitsFromLedger(rows)).toEqual([{ pr: 7, head: H, since: '2027-01-01T00:00:00Z' }]);
  });

  test('a time limit is told from an unreachable host, also next to one', () => {
    expect(ranOutOfTime('time limit')).toBe(true);
    expect(ranOutOfTime('time limit · ssh 255')).toBe(true);
    expect(ranOutOfTime('time limit 386s')).toBe(true);
    expect(ranOutOfTime('time limit 386s · ssh 255')).toBe(true);
    expect(ranOutOfTime('ssh unavailable')).toBe(false);
    expect(ranOutOfTime(null)).toBe(false);
  });

  test('pick: sticky primary · overloaded → other half · both out → grok · grok out → none · never GLM', () => {
    expect(pickReviewer(dec(2, 'terra'), new Set()).reviewer).toBe('terra');
    expect(pickReviewer(dec(2, 'terra'), new Set(['terra'])).reviewer).toBe('claude-acp');
    expect(pickReviewer(dec(3, 'claude-acp', { terra: 'codex L3 ≥ L3' }), new Set(['claude-acp'])).reviewer).toBe('grok');
    expect(pickReviewer(dec(3, 'claude-acp', { terra: 'x', 'claude-acp': 'y', grok: 'grok usage at/over cap or unmeasured' }), new Set()).reviewer).toBe(null);
  });

  test('overload streak counts only inside the cool window', () => {
    const now = new Date('2027-01-01T01:00:00Z');
    expect([...overloadedNow({ overload: { terra: { streak: 2, lastAt: '2027-01-01T00:45:00Z' }, grok: { streak: 1, lastAt: '2027-01-01T00:59:00Z' } } }, policy, now, dec(1, 'terra'))]).toEqual(['terra']);
    expect([...overloadedNow({ overload: { terra: { streak: 2, lastAt: '2027-01-01T00:20:00Z' } } }, policy, now, dec(1, 'terra'))]).toEqual([]);
  });

  test('overload keeps the oldest usable reviewer and leaves other blocks in force', () => {
    const now = new Date('2027-01-01T01:00:00Z');
    const state = { overload: { terra: { streak: 2, lastAt: '2027-01-01T00:45:00Z' }, 'claude-acp': { streak: 2, lastAt: '2027-01-01T00:50:00Z' } } };
    const both = dec(1, 'terra', { grok: 'quota' });
    expect([...overloadedNow(state, policy, now, both)]).toEqual(['claude-acp']);
    const quota = dec(1, 'terra', { 'claude-acp': 'quota', grok: 'quota' });
    expect(pickReviewer(quota, overloadedNow(state, policy, now, quota)).reviewer).toBe('terra');
    const blocked = dec(1, 'terra', { terra: 'quota', 'claude-acp': 'sign-in', grok: 'policy' });
    expect(pickReviewer(blocked, overloadedNow(state, policy, now, blocked)).reviewer).toBeNull();
  });

  test('run state: result → done · alive past 15 min → stalled · dead with 529 → overload · dead otherwise → failed', () => {
    const run: RunRow = { pr: 1, head: H, reviewer: 'terra', token: 't', pid: 1, startedAt: '2027-01-01T00:00:00Z', attempt: 1, log: '' };
    const at = (m: number) => new Date(Date.parse('2027-01-01T00:00:00Z') + m * 60_000);
    const res = { verdict: 'PASS', reviewer: 'terra', security: [], mustFix: [], shouldFix: [] };
    expect([
      runState(run, { alive: false, result: res, logTail: '', now: at(1), policy }),
      runState(run, { alive: true, result: null, logTail: '', now: at(14), policy }),
      runState(run, { alive: true, result: null, logTail: '', now: at(15), policy }),
      runState(run, { alive: false, result: null, logTail: 'error 529 overloaded_error', now: at(3), policy }),
      runState(run, { alive: false, result: null, logTail: 'diff read failed', now: at(3), policy }),
    ]).toEqual(['done', 'running', 'stalled', 'overload', 'failed']);
  });

  test('run state: preserves error provenance across intervening lines and resets on a new named source', () => {
    const run: RunRow = { pr: 1, head: H, reviewer: 'terra', token: 't', pid: 1, startedAt: '2027-01-01T00:00:00Z', attempt: 1, log: '' };
    const now = new Date('2027-01-01T00:03:00Z');
    const classify = (logTail: string) => runState(run, { alive: false, result: null, logTail, now, policy });
    expect([
      classify('GitHub API error\nrequest failed\nrate limit exceeded'),
      classify('gh-governor: GraphQL 429\nretrying after backoff\nrate limit exceeded'),
      classify('Codex API error\nrequest failed\nrate limit exceeded'),
      classify('Codex API error\nrequest failed\n{"failureReason":"rate limit exceeded"}'),
      classify('GitHub API error\nrequest failed\n{"failureReason":"rate limit exceeded"}'),
      classify('Codex API error\ngate API error\nrequest failed\nrate limit exceeded'),
      classify('rate limit exceeded'),
    ]).toEqual(['failed', 'failed', 'overload', 'overload', 'failed', 'failed', 'failed']);
  });

  test('an unparsed FAIL is never cleared as an over-strict finding', () => {
    expect(triageReview({ verdict: 'FAIL', reviewer: 'terra', security: [], mustFix: ['PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).'], shouldFix: [] })).toEqual({
      disposition: 'author-card', must: ['PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).'], edge: [], rejected: [],
    });
  });

  test('triage: security binds · the rest is rejected with its reason · edge is FU class', () => {
    expect(triageReview({ verdict: 'FAIL', reviewer: 'terra', security: [], mustFix: ['이름 바꾸기'], shouldFix: ['주석'] })).toEqual({
      disposition: 'clear', must: [], edge: ['주석'], rejected: [{ text: '이름 바꾸기', why: 'CEO 11-29 17:0x 과한 지적 리젝 — 보안 4종 실결함만 구속' }] });
    expect(triageReview({ verdict: 'FAIL', reviewer: 'terra', security: ['secrets:토큰'], mustFix: ['마스킹'], shouldFix: [] })).toEqual({
      disposition: 'author-card', must: ['secrets:토큰'], edge: ['마스킹'], rejected: [] });
  });

  test('plan: cap 2 of 4 waits → 2 reviews · the rest wait · unknown cap → 0 reviews', () => {
    const waits = [11, 12, 13, 14].map(pr => ({ pr, head: H, since: '2027-01-01T00:00:00Z' }));
    const base = { now: new Date('2026-12-07T08:40:00Z'), waits, state: emptyReviewLoopState(), runStates: new Map(), hasResult: () => false, decide: (pr: number) => pickReviewer(dec(pr, pr % 2 ? 'claude-acp' : 'terra'), new Set()), policy };
    const p = planReviewTick({ ...base, free: 2 });
    expect(p.steps.map(s => `${s.action}:${s.target}:${'reviewer' in s ? s.reviewer : ''}`)).toEqual([`review:11@${H.slice(0, 12)}:claude-acp`, `review:12@${H.slice(0, 12)}:terra`]);
    expect(p.waiting).toBe(2);
    expect(p.held.map(h => h.why)).toEqual([`#13 @${H.slice(0, 12)} 미발사: 빈 슬롯 0`, `#14 @${H.slice(0, 12)} 미발사: 빈 슬롯 0`]);
    const unknown = planReviewTick({ ...base, free: null });
    expect(unknown.steps.length).toBe(0);
    expect(unknown.held.map(h => h.why)).toEqual(waits.map(w => `#${w.pr} @${H.slice(0, 12)} 미발사: 리뷰 슬롯 cap 을 읽지 못함`));
  });

  // REVIEW-LOOP-CLEAR-STALE: a same-head result with no settle record (no run of this loop owns it) is settled · settled once only ·
  // a result of an older head is never applied to the new head
  test('plan: same-head result without a settle record → adopted settle · already settled → nothing · old head result → review the new head', () => {
    const OLD = 'b'.repeat(40); const NEW = 'c'.repeat(40);
    const waits = [{ pr: 21, head: H, since: '2027-01-01T00:00:00Z' }, { pr: 22, head: H, since: '2027-01-01T00:01:00Z' }, { pr: 23, head: NEW, since: '2027-01-01T00:02:00Z' }];
    const state = { ...emptyReviewLoopState(), settled: { [`22@${H.slice(0, 12)}`]: { at: '2027-01-01T00:05:00Z', pr: 22, head: H, reviewer: 'terra', verdict: 'FAIL', disposition: 'clear' as const, must: [], edge: [], rejected: [] } } };
    const saved = new Set([`21@${H}`, `22@${H}`, `23@${OLD}`]); // #23 has a result only for its OLD head
    const p = planReviewTick({ now: new Date(0), waits, state, runStates: new Map(), hasResult: (pr, head) => saved.has(`${pr}@${head}`), free: 2,
      decide: (pr: number) => pickReviewer(dec(pr, 'terra'), new Set()), policy });
    expect(p.steps.map(s => `${s.action}:${s.target}:${'adopted' in s ? 'adopted' : ''}`)).toEqual([`settle:21@${H.slice(0, 12)}:adopted`, `review:23@${NEW.slice(0, 12)}:`]);
    expect(p.waiting).toBe(0);
  });
});

describe('lastReviewPlacementFromLog (REVIEW-LEDGER-REAL-REVIEWER)', () => {
  // 12-08 14:36Z #43854: lane terra · placement fell to grok · grok «Authentication required» — the row must name grok, not terra.
  const tail = '{"pr":"43854","model":"acp:grok/grok-4.7","reviewed":false,"failureReason":"Authentication required","reviewerMixPrimaryLane":"terra","reviewerMixSelectedLane":"grok","reviewer":"grok","fallback":"claude-acp not signed-in on mshq","reviewerFingerprint":"reviewer=grok · primary=terra"}';
  test('the reviewer that actually ran (grok) is returned, so its failure never feeds the terra streak', () => {
    expect(lastReviewPlacementFromLog(tail)).toEqual({ reviewer: 'grok', fallback: 'claude-acp not signed-in on mshq' });
  });
  test('every mix reviewer is read · last one wins · terra still read', () => {
    expect(lastReviewPlacementFromLog('{"reviewer":"terra","fallback":"claude-acp not signed-in on mshq"}')?.reviewer).toBe('terra');
    expect(lastReviewPlacementFromLog('{"reviewer":"claude-acp","fallback":"terra placement: no eligible host"}')?.reviewer).toBe('claude-acp');
    expect(lastReviewPlacementFromLog('{"reviewer":"terra","fallback":"a"}\n{"reviewer":"gemini-acp","fallback":"b \\"q\\""}')).toEqual({ reviewer: 'gemini-acp', fallback: 'b "q"' });
  });
  test('no fallback in the output · an unknown reviewer name → null (the caller keeps the lane reviewer)', () => {
    expect(lastReviewPlacementFromLog('{"reviewer":"grok","verdict":"pass"}')).toBeNull();
    expect(lastReviewPlacementFromLog('{"reviewer":"glm","fallback":"x"}')).toBeNull();
    // Terra r1 #44401: a terra placement followed by an unknown (glm) placement → null (the last one decides), not the old terra
    expect(lastReviewPlacementFromLog('{"reviewer":"terra","fallback":"a"}\n{"reviewer":"glm","fallback":"b"}')).toBeNull();
    expect(lastReviewPlacementFromLog('')).toBeNull();
  });
});

describe('failureReasonFromLog (REVIEW-FAILURE-REASON)', () => {
  test('the self review --json failureReason of a failed run · last one wins · one line ≤ 200', () => {
    expect(failureReasonFromLog('{"pr":"42003","reviewed":false,"failureReason":"ACP handshake timeout (60000ms)","reviewErrorBackend":"agy"}'))
      .toBe('ACP handshake timeout (60000ms)');
    expect(failureReasonFromLog('{"failureReason":"first"}\n{"pr":"1","failureReason":"Authentication required"}')).toBe('Authentication required');
    expect(failureReasonFromLog('{"failureReason":"line one\\nline \\"two\\""}')).toBe('line one line "two"');
    expect(failureReasonFromLog(`{"failureReason":"${'x'.repeat(300)}"}`)).toHaveLength(200);
  });
  test('no reason in the output → null (the caller keeps the bare state)', () => {
    expect(failureReasonFromLog('')).toBeNull();
    expect(failureReasonFromLog('Killed: 9')).toBeNull();
    expect(failureReasonFromLog('{"failureReason":""}')).toBeNull();
    expect(failureReasonFromLog('{"failureReason":"cut off mid')).toBeNull();
  });
});

// REVIEW-REFUSAL-NOT-REVIEWER — the 12-06 16:2x run logs (review-loop/runs/*.log), literal.
describe('refusalFromLog (REVIEW-REFUSAL-NOT-REVIEWER)', () => {
  const merge = '{"pr":"43016","error":"PR 43016: 델타 리뷰를 고정하지 못했습니다 (main-merge-resolution-unknown).","reviewed":false,"verdict":null,"refusal":"delta-base-invalid","deltaOutcome":"refused","deltaRefusal":"main-merge-resolution-unknown","headCommit":"c6d6c62378356f492a6ecef3e2cf6d8be01b1d3b"}';
  const cap = '{"pr":"43002","reviewed":false,"refusal":"waiver-needed","failureReason":"waiver-needed","previousRoundCount":5}';
  test('a refused run names its class · delta refusals carry the delta cause · --full for delta-base-invalid and delta-diff-unavailable', () => {
    expect(refusalFromLog(merge)).toBe('delta-base-invalid:main-merge-resolution-unknown');
    expect(refusalFromLog(cap)).toBe('waiver-needed');
    expect(refusalWantsFull(refusalFromLog(merge))).toBe(true);
    expect(refusalWantsFull(refusalFromLog('{"refusal":"delta-diff-unavailable"}'))).toBe(true);
    expect(refusalWantsFull(refusalFromLog('{"deltaRefusal":"delta-diff-unavailable"}'))).toBe(true);
    expect(refusalWantsFull(refusalFromLog(cap))).toBe(false);
    expect(refusalWantsFull(null)).toBe(false);
  });
  test('no refusal → null · a reason-less refusal still reads as the failure reason', () => {
    expect(refusalFromLog('{"pr":"1","failureReason":"ACP handshake timeout (60000ms)"}')).toBeNull();
    expect(refusalFromLog('')).toBeNull();
    expect(failureReasonFromLog(merge)).toBe('refused: delta-base-invalid:main-merge-resolution-unknown');
  });

  // REVIEW-POOL-NO-VERDICT (12-13 measured: #45628 — 77 terra runs on one head in 24h · 73 «failed» · not one charged to retries).
  test('same-head cap: no-result runs (failed · stale-head) count · at the cap the key is held with an incident · a new key runs', () => {
    const st = emptyReviewLoopState();
    const k = `21@${H.slice(0, 12)}`;
    for (const refused of ['stale-head:f9e6428b610f', null, 'delta-base-invalid:compare-unavailable']) if (countsSameHeadRun(refused)) chargeSameHeadRun(st, k, '2027-01-01T00:00:00Z');
    expect(countsSameHeadRun('review-placement-unavailable')).toBe(false);
    expect(countsSameHeadRun('waiver-needed')).toBe(false);
    expect(st.headRuns?.[k]?.n).toBe(3);
    const H2 = 'b'.repeat(40);
    const p = planReviewTick({ now: new Date('2027-01-01T00:01:00Z'), state: st, runStates: new Map(), hasResult: () => false, free: 4, policy,
      waits: [{ pr: 21, head: H, since: '2027-01-01T00:00:00Z' }, { pr: 22, head: H2, since: '2027-01-01T00:00:00Z' }],
      decide: (pr: number) => pickReviewer(dec(pr, 'terra'), new Set()) });
    expect(p.steps.map(s => s.target)).toEqual([`22@${H2.slice(0, 12)}`]);
    expect(p.held.map(h => h.target)).toEqual([k]);
    expect(p.incidents.map(i => i.key)).toEqual([`review-loop:no-result:${k}`]);
    // below the cap the same key is still reviewed
    const two = emptyReviewLoopState(); chargeSameHeadRun(two, k, '2027-01-01T00:00:00Z'); chargeSameHeadRun(two, k, '2027-01-01T00:05:00Z');
    const q = planReviewTick({ now: new Date('2027-01-01T01:00:00Z'), state: two, runStates: new Map(), hasResult: () => false, free: 4, policy,
      waits: [{ pr: 21, head: H, since: '2027-01-01T00:00:00Z' }], decide: (pr: number) => pickReviewer(dec(pr, 'terra'), new Set()) });
    expect(q.steps.map(s => s.target)).toEqual([k]);
  });

  test('stale-head re-key applies to any wait source (a train ask on the old head is keyed by the PR\'s current head)', () => {
    const H2 = 'c'.repeat(40);
    const headNow = { '45628': { old: H, now: H2, at: '2027-01-01T00:00:00Z' } };
    const train = [{ pr: 45628, head: H, since: '2027-01-01T00:00:00Z', trainAskedAt: '2027-01-01T00:00:00Z' }];
    const r = rekeyStaleWaits(train, headNow);
    expect(r.waits.map(w => w.head)).toEqual([H2]);
    expect(Object.keys(r.keep)).toEqual(['45628']);
  });

  test('a shorter stall budget holds only the stalled PR head even with a shared diff identity', () => {
    const state = emptyReviewLoopState();
    state.stalls = { '21@aaaaaaaaaaaa': 2 };
    const plan = (head: string) => planReviewTick({ now: new Date('2027-01-01T01:00:00Z'), state, runStates: new Map(),
      hasResult: () => false, free: 1, policy: { ...policy, stallMaxPerHead: 2 }, identityKey: () => 'shared',
      waits: [{ pr: 21, head, since: '2027-01-01T00:00:00Z' }], decide: pr => pickReviewer(dec(pr, 'terra'), new Set()) });
    expect(plan(H).steps).toEqual([]);
    expect(plan(H).incidents.map(i => i.key)).toEqual(['review-loop:stalled:21@aaaaaaaaaaaa']);
    expect(plan('b'.repeat(40)).steps.map(s => s.action)).toEqual(['review']);
  });

  test('same-head cap survives 600 other keys (a key at the cap is never evicted · the map stays bounded)', () => {
    const st = emptyReviewLoopState();
    const held = `31@${H.slice(0, 12)}`;
    for (let i = 0; i < 3; i++) chargeSameHeadRun(st, held, '2027-01-01T00:00:00Z', 3);
    for (let i = 0; i < 600; i++) chargeSameHeadRun(st, `${1000 + i}@${H.slice(0, 12)}`, '2027-01-01T00:01:00Z', 3);
    expect(st.headRuns?.[held]?.n).toBe(3);
    expect(Object.keys(st.headRuns ?? {}).length).toBe(500);
  });
});
