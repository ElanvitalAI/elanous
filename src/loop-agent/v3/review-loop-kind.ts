import { readReviewProof, reviewScenePass } from '../../kit/review-loop/proof.js';
// LOOP-AGENT v3 executor kind `review-loop.observe` — JUD-LOOP-REVIEW (대표 11-30 18:4x «네» · 판정국 루프화 · REVIEW-1 탭 흡수).
//
// S: security-4 PRs wait in the land graph as `review-required` until a PASS/WARN review with no security finding sits on their head;
//    the review was run by hand from the REVIEW-1 / JUD tabs (`eln self review <PR>`) — nobody owned «every waiting PR gets one».
// C: a new supervisor is a plugin — an agent.yaml instance on a shared kind, no agent-specific TS (대표 11-28 08:4x). The reviewer
//    choice already has ONE reader (kit/review-mix · Terra 50 : Claude ACP 50 sticky by PR · blocked half → the other · both → grok
//    under its cap · GLM never) and the slot cap has ONE ledger (ReviewSlotLedger · the guardian's stage-slots review cap #41001).
// A: observe = the land graph's latest `review-required` rows ⊕ this agent's runs (pid alive? · result saved? · log tail) ⊕ free
//    slots → kit/review-loop plan: settle finished runs (triage: security-4 real defects bind → the author via the land graph's
//    security-finding card · everything else is rejected as over-strict with its reason ⊕ edge = FU class, no cell) · start reviews
//    inside the cap with the mix reviewer minus overloaded ones · none left → one 판정국 delta-waiver card to the L0.
//    acts: `review` (slot acquire ⊕ detached `eln self review <PR> --json` with the chosen reviewer's flags) · `settle` (release ⊕
//    verdict row ⊕ triage file the land graph reads — also a same-head result no run of this loop owns and nothing settled yet,
//    REVIEW-LOOP-CLEAR-STALE) · `waiver-card` (one mail to the L0 per PR head).
//
// 세 얼굴: 관측 = <home>/review-loop.json (runs · overload streaks · retries · verdict rows · picks · KPI review_waiting) ⊕
//          <home>/verdicts.jsonl ⊕ the tick report / 판단 근거 = review-mix.yaml ⊕ agent.yaml policies / 수복과 인계 = overload ×2 →
//          the other half · no result in no_result_min → stop that pid · reviewer failures → retry budget then L0 incident.
//          Expiry or a newer same-head train ask resets the budget; <home>/journal records each reset.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { agentHome } from '../memory.js';
import { appendJournal } from '../journal.js';
import { pn } from '../policy-context.js';
import type { ReviewDecision, Reviewer } from '../../kit/review-mix/index.js';
import {
  countsReviewRetry, failureReasonFromLog, lastReviewPlacementFromLog, refusalFromLog, refusalWantsFull, judgeRequestWaits, mergeWaits, trainRequestWaits, overloadedNow, pickReviewer, planReviewTick, prioritizeWaits, readReviewLoopState, reviewLoopPolicy, reviewWaitsFromLedger, runKey, runState, triageReview,
  verdictClears, writeReviewLoopState, type ReviewLoopState, type ReviewResultView, type ReviewWait, type RunRow, type RunState, type Step, type VerdictRow,
} from '../../kit/review-loop/index.js';
import {
  decideReviewFromAllocation,
  readLlmAllocationLedger,
} from '../../kit/llm-allocation/index.js';
import { assignReview, recordReviewResult, requestReview, startReviewRun } from '../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../kit/stage-ledger/review-live.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../kit/receipt-identity/index.js';
import { gitAt } from '../../git-fs/smart-run.js';

import { landTrainQueuePath, parseQueue } from '../../land-graph/train/queue.js';

export const REVIEW_LOOP_KIND = 'review-loop.observe';

/** Retry classification shared by the review KPI and the situation ledger reader. */
export function classifyReviewRetry(count: number, lastFailure: string | undefined, trainAskedAt: string | undefined, now: Date, policy: { retryMax: number; retryExpireMin: number }): boolean {
  const failedAt = Date.parse(lastFailure ?? '');
  return count > policy.retryMax && Number.isFinite(failedAt)
    && !(Date.parse(trainAskedAt ?? '') > failedAt)
    && now.getTime() - failedAt < policy.retryExpireMin * 60_000;
}

export interface ReviewLoopDeps {
  sameIdentity?(pr: number, oldHead: string, newHead: string, verdict?: string, repo?: string): boolean;
  identityKey?(pr: number, head: string, repo?: string): string | null;
  /** The land graph ledger rows (tail is enough · null = unreadable). */
  landRows(): ReadonlyArray<Record<string, unknown>> | null;
  /** P0 cars currently in the land train's queue · null = unreadable. */
  landQueueP0?(): Set<number> | null;
  /** The mix decision for a PR (kit/review-mix liveReviewDecision) — `authorFamilies` = the author's model families (independence ·
   *  JUD-KINGDOM-LOOP-TAKEOVER: the author's family never judges its own PR). */
  decide(pr: number, authorFamilies?: readonly string[]): ReviewDecision;
  /** JUD-KINGDOM-LOOP-TAKEOVER: the judge butler's security-only requests in the review ledger (kit/review-loop judgeRequestWaits) ·
   *  absent = none (old deps). */
  judgeRequests?(): ReviewWait[];
  /** TRAIN-REVIEW-SELF-DISPATCH: the land train's requests in the review ledger (kit/review-loop trainRequestWaits) · absent = none. */
  trainRequests?(nowMs: number, maxAgeMin: number): ReviewWait[];
  /** TRAIN-REVIEW-SELF-DISPATCH: why the review door refuses this head over its round cap with no OP allow-list grant (the door's own
   *  breaker lock names this head ⊕ the PR is not on the OP list) · null = it would run · absent = not read (old deps). */
  overCap?(pr: number, head: string): string | null;
  /** JUD-KINGDOM-LOOP-TAKEOVER: the PR author's model families (review-mix.yaml independence.author_signals over the head branch ·
   *  commit messages) · [] = no signal (unknown author) · null = the lookup failed → that PR waits for the next tick (fail closed) ·
   *  absent = independence not read (old deps). */
  authorFamilies?(pr: number, head: string, trainRepo?: string): readonly string[] | null;
  /** Free review slots now (cap − occupied) · null = cap unknown. */
  freeSlots(): number | null;
  /** The saved completed review of this exact head · null = none yet. */
  result(pr: number, head: string): ReviewResultView | null;
  alive(pid: number): boolean;
  logTail(path: string): string;
  /** Acquire one slot and start the review detached · the slot token and child pid, or why not. */
  start(pr: number, head: string, reviewer: Reviewer, log: string, opts?: { scope?: string; authorFamilies?: readonly string[]; full?: boolean; trainRepo?: string }): { ok: true; token: string | null; pid: number } | { ok: false; why: string };
  /** Release a slot (outcome recorded by the ledger). */
  release(token: string | null, outcome: Record<string, unknown>): void;
  /** Keep a running review's slot fresh (the ledger reclaims a holder silent for 15 min). */
  heartbeat(token: string | null): void;
  /** Stop a stalled run (exact pid only). */
  stop(pid: number): boolean;
  /** Write the triage file the land graph reads (a clear triage of a non-PASS/WARN verdict). */
  writeTriage(pr: number, head: string, row: VerdictRow): boolean;
  post(key: string, to: string, body: string, kind: string): number | string | null | false;
}

export function createReviewLoopBody(env: BodyEnv, deps: ReviewLoopDeps = liveReviewLoopDeps(env)): AgentBody {
  const home = agentHome(env.stateRoot, env.card.id);
  let st: ReviewLoopState = readReviewLoopState(home);
  let steps: Step[] = [];
  let waits: ReviewWait[] = [];
  let authorFamiliesOf: (pr: number) => readonly string[] | undefined = () => undefined;
  const results = new Map<string, ReviewResultView | null>();
  // REVIEW-LOOP-CLEAR-STALE: a result reader that throws (a corrupt file the reader did not expect) never aborts the tick — the
  // PR×head is held out (neither settled nor reviewed again over it) with the reason in the facts.
  const unreadableResults = new Map<string, string>();
  const resultOf = (pr: number, head: string): ReviewResultView | null => {
    const k = runKey(pr, head);
    if (!results.has(k)) {
      try { results.set(k, deps.result(pr, head)); } catch (e) { results.set(k, null); unreadableResults.set(k, e instanceof Error ? e.message : String(e)); }
    }
    return results.get(k) ?? null;
  };

  const observe = (ctx: { now: Date }): Observation => {
    const policy = reviewLoopPolicy(pn);
    st = readReviewLoopState(home); results.clear(); unreadableResults.clear(); steps = [];
    const rows = deps.landRows();
    // JUD-KINGDOM-LOOP-TAKEOVER: the judge butler's security-only requests (landed heads · scope security-4) join the same queue —
    // read on their own: a land-ledger outage does not stop security judgments already in the review ledger
    let judgeWaits: ReviewWait[] = [];
    try { judgeWaits = deps.judgeRequests?.() ?? []; } catch { judgeWaits = []; }
    // TRAIN-REVIEW-SELF-DISPATCH: the land train's held security-4 heads (review ledger · via land-train) join the same queue
    let trainWaits: ReviewWait[] = [];
    try { trainWaits = deps.trainRequests?.(ctx.now.getTime(), policy.trainRequestMaxAgeMin) ?? []; } catch { trainWaits = []; }
    if (!rows && !judgeWaits.length && !trainWaits.length) return { kpi: null, subjects: [], facts: ['착지 그래프 원장을 읽지 못했다 — review-required 목록 없음'], unreadable: 'land-graph ledger unreadable (src/loop-agent/v3/review-loop-kind.ts observe)' };
    const landWaits = rows ? reviewWaitsFromLedger(rows as Parameters<typeof reviewWaitsFromLedger>[0]) : [];
    waits = mergeWaits(mergeWaits(landWaits, judgeWaits, deps.sameIdentity), trainWaits, deps.sameIdentity);
    // REVIEW-STAGE-ONE-LEDGER: record requested PR×head entries in the ONE review stage ledger (owner = REVIEW-LOOP).
    try {
      const rio = liveReviewIo(env.stateRoot);
      if (rio) {
        for (const w of landWaits) requestReview(rio, { pr: w.pr, head: w.head, actor: env.card.address, via: 'review-loop', reason: 'land-graph review-required' }, ctx.now);
      }
    } catch { /* ledger record never aborts observe */ }
    const runStates = new Map<string, RunState>();
    for (const run of st.runs) {
      const s = runState(run, { alive: run.pid !== null && deps.alive(run.pid), result: resultOf(run.pr, run.head), logTail: deps.logTail(run.log), now: ctx.now, policy });
      runStates.set(runKey(run.pr, run.head), s);
      if (s === 'running') deps.heartbeat(run.token);
    }
    const overloaded = overloadedNow(st, policy, ctx.now);
    const free = deps.freeSlots();
    // Independence: the author's families per PR×head · a failed lookup (null) holds that PR out of this tick (fail closed)
    const familiesOf = new Map<number, readonly string[] | undefined>();
    const unread: number[] = [];
    for (const w of waits) {
      if (familiesOf.has(w.pr)) continue;
      let f: readonly string[] | null | undefined;
      try { f = deps.authorFamilies ? deps.authorFamilies(w.pr, w.head, w.trainRepo) : undefined; } catch { f = null; }
      if (f === null) unread.push(w.pr); else familiesOf.set(w.pr, f);
    }
    const families = (pr: number): readonly string[] | undefined => familiesOf.get(pr);
    for (const w of waits) resultOf(w.pr, w.head);
    const badResult = waits.filter(w => unreadableResults.has(runKey(w.pr, w.head)) && !unread.includes(w.pr));
    const eligible = waits.filter(w => !unread.includes(w.pr) && !badResult.includes(w));
    const p0First = Boolean(pn('priority_p0_first'));
    const trainFirst = Boolean(pn('priority_train_asks_first'));
    const p0 = p0First ? deps.landQueueP0?.() ?? null : null;
    const queueUnreadable = p0First && p0 === null;
    const planWaits = queueUnreadable || (!p0First && !trainFirst) ? eligible : prioritizeWaits(eligible, {
      p0,
      trainAsked: new Set(trainFirst ? trainWaits.map(w => `${w.pr}@${w.head}`) : []),
    });
    const overCapWaits: { pr: number; head: string; why: string }[] = [];
    const plan = planReviewTick({ waits: planWaits, now: ctx.now, state: st, runStates, hasResult: (pr, head) => resultOf(pr, head) !== null, free, sameIdentity: deps.sameIdentity, identityKey: deps.identityKey,
      decide: pr => pickReviewer(deps.decide(pr, families(pr)), overloaded), policy,
      ...(deps.overCap ? { overCap: (pr: number, head: string) => { try { const why = deps.overCap!(pr, head); if (why) overCapWaits.push({ pr, head, why }); return why; } catch { return null; } } } : {}) });
    if (unread.length) plan.lines.push(`작성자 계열 조회 실패 → 이번 틱 보류(독립성 fail closed): ${unread.map(n => `#${n}`).join(' ')}`);
    if (badResult.length) plan.lines.push(`리뷰 결과 읽기 실패 → 정리·재리뷰 보류: ${badResult.map(w => `#${w.pr} @${w.head.slice(0, 12)} (${(unreadableResults.get(runKey(w.pr, w.head)) ?? '').slice(0, 80)})`).join(' · ')}`);
    authorFamiliesOf = families;
    steps = plan.steps;
    const running = [...runStates.values()].filter(s => s === 'running').length;
    const deadWaits = waits.filter(w => {
      const k = runKey(w.pr, w.head, deps.identityKey?.(w.pr, w.head, w.trainRepo));
      return classifyReviewRetry(st.retries[k] ?? 0, st.retryFailedAt?.[k], w.trainAskedAt, ctx.now, policy);
    });
    const deadWaiting = deadWaits.filter(w => {
      const k = runKey(w.pr, w.head, deps.identityKey?.(w.pr, w.head, w.trainRepo));
      return unread.includes(w.pr) || badResult.includes(w) || plan.held.some(h => h.target === k) || overCapWaits.some(x => x.pr === w.pr && x.head === w.head);
    }).length;
    const reviewWaiting = plan.waiting + unread.length + badResult.length - deadWaiting;
    const kpi = { review_waiting: reviewWaiting, review_dead_rows: deadWaiting, running, cap: free === null ? null : free + running };
    st.kpi = kpi;
    for (const inc of plan.incidents) st.incidents.push(inc.key.replace(/^review-loop:no-result:/u, ''));
    const resetKeys = new Set(plan.retryResets.map(reset => reset.target));
    for (const target of resetKeys) {
      delete st.retries[target];
      if (st.retryFailedAt) delete st.retryFailedAt[target];
    }
    st.incidents = st.incidents.filter(target => !resetKeys.has(target));
    if (writeReviewLoopState(home, st) && plan.retryResets.length) {
      try { appendJournal(home, plan.retryResets.map(({ target, count, reason }) => ({
        v: 1, at: ctx.now.toISOString(), agent: env.card.id, status: 'acted',
        action: 'retry-reset', target, what: `${target} 리뷰 재시도 초기화 · ${reason}`, why: reason,
        before: String(count), after: '0', evidence: ['review-loop.json'], undo: null, source: 'tick', by: env.card.address,
      }))); } catch (error) { plan.lines.unshift(`리뷰 재시도 초기화 일지 쓰기 실패 — ${String(error)}`); }
    }
    const subjects: Subject[] = [
      ...steps.map(s => ({ id: s.target, kind: s.action, summary: s.why.slice(0, 160) })),
      ...plan.held.map(h => ({ id: h.target, kind: 'hold', summary: h.why.slice(0, 160) })),
      // A previously noted over-cap wait still counts in the KPI, even though it needs no new action.
      ...overCapWaits.filter(w => !steps.some(s => s.action === 'over-cap-note' && s.pr === w.pr && s.head === w.head))
        .map(w => ({ id: runKey(w.pr, w.head, deps.identityKey?.(w.pr, w.head, waits.find(x => x.pr === w.pr && x.head === w.head)?.trainRepo)), kind: 'hold', summary: w.why.slice(0, 160) })),
      ...unread.map(pr => ({ id: `#${pr}`, kind: 'hold', summary: `작성자 계열 조회 실패 → 이번 틱 보류` })),
      ...badResult.map(w => ({ id: runKey(w.pr, w.head), kind: 'hold', summary: `리뷰 결과 읽기 실패 → 정리·재리뷰 보류` })),
    ];
    return {
      kpi: reviewWaiting, subjects,
      facts: [
        `review-required ${waits.length}${waits.some(w => w.scope) ? ` (판정 집사 보안 판정 ${waits.filter(w => w.scope).length})` : ''}${trainWaits.length ? ` (착지 열차 요청 ${trainWaits.length})` : ''} · 진행 ${running} · 빈 슬롯 ${free ?? '모름'} · 대기 ${reviewWaiting} · 재시도 소진 ${deadWaiting}${overloaded.size ? ` · 과부하 제외 ${[...overloaded].join(',')}` : ''}`,
        ...(queueUnreadable ? ['착지 열차 큐를 읽지 못했다 — 이번 틱은 기존 리뷰 대기 순서를 사용'] : []),
        ...plan.lines.slice(0, 8),
      ],
      ...(plan.incidents.length ? { incidents: plan.incidents.map(x => ({ key: x.key, owner: env.card.supervisor, detail: x.detail, severity: 'P2', refs: [x.key] })) } : {}),
    };
  };

  const plan: AgentBody['plan'] = (): PlannedAction[] => steps.map(s => ({ action: s.action, target: s.target, why: s.why }));
  const stepOf = <A extends Step['action']>(action: A, target: string): Extract<Step, { action: A }> | undefined =>
    steps.find(s => s.action === action && s.target === target) as Extract<Step, { action: A }> | undefined;

  /** A completed review of pr@head → verdict row ⊕ settle record ⊕ triage file (clear triage of a non-PASS/WARN verdict) ⊕ the ONE
   *  review stage ledger. Mutates `st` (the caller writes it). `fallbackReviewer` = the run's reviewer when the result names none. */
  const settleDone = (pr: number, head: string, res: ReviewResultView, fallbackReviewer: string, at: string, now: Date, target: string): string => {
    const t = triageReview(res, reviewScenePass(pr, head));
    const row: VerdictRow = { at, pr, head, reviewer: res.reviewer || fallbackReviewer, verdict: res.verdict, disposition: t.disposition, must: t.must, edge: t.edge, rejected: t.rejected };
    st.settled[target] = row;
    appendVerdict(home, row);
    const wrote = t.disposition === 'clear' && !verdictClears(res.verdict) ? deps.writeTriage(pr, head, row) : null;
    // REVIEW-STAGE-ONE-LEDGER: record completed result in the ONE review stage ledger.
    try {
      const rio = liveReviewIo(env.stateRoot);
      if (rio) {
        recordReviewResult(rio, {
          pr, head, actor: env.card.address, via: 'review-loop', reviewer: row.reviewer,
          reviewed: true, verdict: res.verdict, disposition: t.disposition, must: t.must, edge: t.edge,
          rejected: t.rejected, securityFindings: res.security,
          ...readReviewProof({ ...res }),
          ...(res.fallback ? { reason: `fallback: ${res.fallback}` } : {}),
        }, now);
      }
    } catch { /* fail-soft */ }
    if (res.findings) {
      const pending = t.pendingScenes?.length ? ` · 작성자 scene 대기 ${t.pendingScenes.join(', ')}` : '';
      return `#${pr} ${res.verdict} → ${t.disposition === 'clear' ? '코어 종료' : '코어 확인 대기'}${pending}`;
    }
    return `#${pr} ${res.verdict} by ${row.reviewer || '?'} → ${t.disposition === 'clear' ? `종료(보안 지적 없음${t.rejected.length ? ` · 리젝 ${t.rejected.length}` : ''}${t.edge.length ? ` · 엣지 scene ${t.edge.length}` : ''}${wrote === null ? '' : wrote ? ' · 판정 파일' : ' · 판정 파일 실패'})` : `필수 ${t.must.length} → 작성자(착지 그래프 security-finding 카드)`}`;
  };

  const actions: AgentBody['actions'] = {
    review: {
      describe: '리뷰 슬롯 하나를 잡고 혼합 정책이 고른 리뷰어로 `eln self review <PR> --json` 을 띄운다(분리 실행 · 결과 = review-results/pr-<PR>-<head12>.json · 착지 그래프가 읽는다)',
      run: (target, ctx): ActionResult => {
        const s = stepOf('review', target);
        if (!s) return { ok: false, line: `${target}: 방금 판정의 리뷰가 아니다` };
        mkdirSync(join(home, 'runs'), { recursive: true });
        const log = join(home, 'runs', `${target.replace('@', '-')}-${ctx.now.getTime()}.log`);
        const fams = authorFamiliesOf(s.pr);
        // REVIEW-REFUSAL-NOT-REVIEWER: the last run of this head was refused delta-base-invalid → this one runs --full
        const full = (readReviewLoopState(home).fullNext ?? []).includes(target);
        const r = deps.start(s.pr, s.head, s.reviewer, log, { ...(s.trainRepo ? { trainRepo: s.trainRepo } : {}), ...(s.scope ? { scope: s.scope } : {}), ...(fams !== undefined ? { authorFamilies: fams } : {}), ...(full ? { full: true } : {}) });
        if (!r.ok) return { ok: true, line: `#${s.pr} 리뷰 시작 안 함 — ${r.why} (다음 틱)` };
        st = readReviewLoopState(home);
        const attempt = (st.retryFailedAt?.[target] ? st.retries[target] ?? 0 : 0) + 1;
        st.runs.push({ pr: s.pr, head: s.head, runKey: target, reviewer: s.reviewer, token: r.token, pid: r.pid, startedAt: ctx.now.toISOString(), attempt, log, ...(s.scope ? { scope: s.scope } : {}), ...(s.trainRepo ? { trainRepo: s.trainRepo } : {}), ...(full ? { full: true } : {}) });
        st.picks.push({ at: ctx.now.toISOString(), pr: s.pr, reviewer: s.reviewer });
        writeReviewLoopState(home, st);
        // REVIEW-STAGE-ONE-LEDGER: record assigned → running in the ONE review stage ledger.
        try {
          const rio = liveReviewIo(env.stateRoot);
          if (rio) {
            assignReview(rio, { pr: s.pr, head: s.head, actor: env.card.address, via: 'review-loop', reviewer: s.reviewer, engine: s.reviewer, slotToken: r.token, attempt }, ctx.now);
            startReviewRun(rio, { pr: s.pr, head: s.head, actor: env.card.address, via: 'review-loop', reviewer: s.reviewer, engine: s.reviewer, slotToken: r.token, pid: r.pid, attempt }, ctx.now);
          }
        } catch { /* fail-soft */ }
        return { ok: true, line: `#${s.pr} @${s.head.slice(0, 12)} ${s.scope ? `보안 판정(${s.scope}) ` : ''}리뷰 시작 · reviewer=${s.reviewer}${fams?.length ? ` · author=${fams.join('+')}` : ''} · pid ${r.pid}`, undo: `pid ${r.pid} 정지 ⊕ 슬롯 반납` };
      },
    },
    settle: {
      describe: '끝난 리뷰를 정리 — 슬롯 반납 · 결과 판정(보안 4종 실결함 = 필수 → 작성자 · 그 밖 = 과한 지적 리젝 ⊕ 엣지 FU 분류) · 판정 줄 · 과부하 연속 집계 · PR 내용에 대한 리뷰 실패만 재시도 집계',
      run: (target, ctx): ActionResult => {
        const s = stepOf('settle', target);
        if (!s) return { ok: false, line: `${target}: 방금 판정의 정리가 아니다` };
        st = readReviewLoopState(home);
        const at = ctx.now.toISOString();
        // REVIEW-LOOP-CLEAR-STALE: a same-head result no run of this loop owns — settle from the result file alone (idempotent: a
        // settle record written since the plan wins · no slot · no overload streak · the reviewer is the one the result names)
        if ('adopted' in s) {
          if (st.settled[target]) return { ok: true, line: `#${s.pr} @${s.head.slice(0, 12)} 이미 정리됨 — 다시 정리 안 함` };
          const res = resultOf(s.pr, s.head);
          if (!res) return { ok: true, line: `#${s.pr} @${s.head.slice(0, 12)} 결과를 다시 읽지 못함 — 정리 보류(다음 틱)${unreadableResults.has(target) ? ` · ${unreadableResults.get(target)!.slice(0, 80)}` : ''}` };
          const line = settleDone(s.pr, s.head, res, '', at, ctx.now, target);
          writeReviewLoopState(home, st);
          return { ok: true, line: `${line} · 이 루프 실행 아님(같은 head 옛 결과 정리)` };
        }
        const run = s.run;
        if (!st.runs.some(r => r.log === run.log && (r.runKey ?? runKey(r.pr, r.head)) === target)) return { ok: true, line: `${target} 이미 정리됨` };
        if (s.state === 'stalled' && run.pid !== null) deps.stop(run.pid);
        deps.release(run.token, { by: `loop:${env.card.id}`, state: s.state, reviewer: run.reviewer });
        st.runs = st.runs.filter(r => r.pr !== run.pr || r.head !== run.head);
        let line: string;
        if (s.state === 'done') {
          const res = resultOf(run.pr, run.head);
          if (!res) { writeReviewLoopState(home, st); return { ok: true, line: `#${run.pr} 결과를 다시 읽지 못함 — 슬롯만 반납 · 다음 틱에 같은 head 결과로 정리` }; }
          st.overload[res.reviewer || run.reviewer] = { streak: 0, lastAt: at };
          line = settleDone(run.pr, run.head, res, run.reviewer, at, ctx.now, target);
        } else if (s.state === 'overload') {
          const routed = lastReviewPlacementFromLog(deps.logTail(run.log));
          const reviewer = routed?.reviewer ?? run.reviewer;
          const prev = st.overload[reviewer]?.streak ?? 0;
          st.overload[reviewer] = { streak: prev + 1, lastAt: at };
          try {
            const rio = liveReviewIo(env.stateRoot);
            if (rio) recordReviewResult(rio, { pr: run.pr, head: run.head, actor: env.card.address, via: 'review-loop', reviewer, reviewed: false, verdict: null, overload: true, ...(routed?.fallback ? { reason: `fallback: ${routed.fallback}` } : {}), failureReason: 'provider overload' }, ctx.now);
          } catch { /* fail-soft */ }
          line = `#${run.pr} ${reviewer} 과부하 ${prev + 1}회 연속`;
        } else {
          const tail = s.state === 'failed' ? deps.logTail(run.log) : '';
          const routed = lastReviewPlacementFromLog(tail);
          const refused = s.state === 'failed' ? refusalFromLog(tail) : null;
          const cause = failureReasonFromLog(tail);
          const charged = refused?.split(':', 1)[0] !== 'waiver-needed' && countsReviewRetry(cause);
          if (charged) {
            st.retries[target] = (st.retryFailedAt?.[target] ? st.retries[target] ?? 0 : 0) + 1;
            (st.retryFailedAt ??= {})[target] = at;
          }
          try {
            const rio = liveReviewIo(env.stateRoot);
            // REVIEW-REFUSAL-NOT-REVIEWER: a refusal is the PR's state — the row carries `refused` and the failure streak skips it
            if (rio) recordReviewResult(rio, { pr: run.pr, head: run.head, actor: env.card.address, via: 'review-loop', reviewer: routed?.reviewer ?? run.reviewer, reviewed: false, verdict: null, failed: !refused, ...(routed?.fallback ? { reason: `fallback: ${routed.fallback}` } : {}), failureReason: cause ? `${s.state}: ${cause}` : s.state, ...(refused ? { refused } : {}) }, ctx.now);
          } catch { /* fail-soft */ }
          const fullNext = (st.fullNext ?? []).filter(k => k !== target);
          st.fullNext = (refusalWantsFull(refused) && !run.full ? [...fullNext, target] : fullNext).slice(-200);
          const retry = charged ? `재시도 집계 ${st.retries[target]}` : '재시도 집계 제외';
          line = `#${run.pr} ${run.reviewer} ${cause ?? s.state} · ${retry}${st.fullNext.includes(target) ? ' · 다음 실행 --full' : ''}`;
        }
        writeReviewLoopState(home, st);
        return { ok: true, line };
      },
    },
    'over-cap-note': {
      describe: '리뷰 문이 r5 상한으로 거절하는 head(OP 허용 목록 밖) — 리뷰를 보내지 않고 L0(OP)에 한 줄 · PR head 당 1회',
      run: (target): ActionResult => {
        const s = stepOf('over-cap-note', target);
        if (!s) return { ok: false, line: `${target}: 방금 판정의 상한 줄이 아니다` };
        const body = `[리뷰 루프 → ${env.card.supervisor} · 리뷰 상한] #${s.pr} @${s.head.slice(0, 12)} — ${s.why} · 리뷰를 보내지 않았다 · 풀기: OP traffic.json reviewOverCapAllow 에 #${s.pr} ⊕ --over-cap-reason · 또는 OP waiver`;
        const id = deps.post(`${env.card.id}:over-cap:${target}`, env.card.supervisor, body, 'info');
        if (id === false) return { ok: false, line: `${env.card.supervisor} 우편 실패` };
        st = readReviewLoopState(home);
        st.overCapNoted = [...(st.overCapNoted ?? []).filter(k => k !== target), target].slice(-200);
        writeReviewLoopState(home, st);
        return { ok: true, line: `#${s.pr} 상한 줄 → ${env.card.supervisor} ${id === null ? '이미 있음' : `#${id}`}`, ...(typeof id === 'number' ? { ref: `msg:${id}` } : {}) };
      },
    },
    'waiver-card': {
      describe: '리뷰어가 모두 막힘(Terra·Claude ACP 막힘 ⊕ grok 사용량 상한 이상) — 판정국 델타 waiver 카드 한 장을 L0(OP · JUD 탭 은퇴 12-01)에 · PR head 당 1회',
      run: (target): ActionResult => {
        const s = stepOf('waiver-card', target);
        if (!s) return { ok: false, line: `${target}: 방금 판정의 카드가 아니다` };
        const body = `[리뷰 루프 → ${env.card.supervisor} · 판정국 델타 waiver 카드] #${s.pr} @${s.head.slice(0, 12)} — 리뷰어가 모두 막혔다: ${s.why} · 선택지: ① 델타 waiver(보안 4종 경로 diff 직접 판정) ② 리뷰어 회복까지 대기 · GLM 대체 없음(CEO 11-01)`;
        const id = deps.post(`${env.card.id}:waiver:${target}`, env.card.supervisor, body, 'request');
        if (id === false) return { ok: false, line: `${env.card.supervisor} 우편 실패` };
        st = readReviewLoopState(home);
        if (!st.waived.includes(target)) st.waived.push(target);
        st.waived = st.waived.slice(-200);
        writeReviewLoopState(home, st);
        return { ok: true, line: `${env.card.supervisor} waiver 카드 ${id === null ? '이미 있음' : `#${id}`}`, ...(typeof id === 'number' ? { ref: `msg:${id}` } : {}) };
      },
    },
  };
  return { observe, plan, actions, slotLimitedActions: new Set(['review']) };
}

function appendVerdict(home: string, row: VerdictRow): void {
  try { mkdirSync(home, { recursive: true }); appendFileSync(join(home, 'verdicts.jsonl'), `${JSON.stringify(row)}\n`); } catch { /* the state row carries it */ }
}

// ── live doors ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const LEDGER_TAIL_BYTES = 768 * 1024; // not-policy: read window of the land ledger (a few hours of rows)

export const triagePath = (dir: string, pr: number, head: string): string => join(dir, `triage-${pr}-${head.slice(0, 12)}.json`);

/** A saved completed review of this head (the same file the land graph reads) as the loop's view. */
export function readReviewResultView(dir: string, pr: number, head: string): ReviewResultView | null {
  let j: Record<string, unknown>;
  try { j = JSON.parse(readFileSync(join(dir, `pr-${pr}-${head.slice(0, 12)}.json`), 'utf8')) as Record<string, unknown>; } catch { return null; }
  if (j.reviewed !== true || j.invalid === true || typeof j.verdict !== 'string' || j.headCommit !== head) return null;
  const { readTerraReview } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
  const t = readTerraReview(dir, pr, head);
  const strs = (v: unknown) => (Array.isArray(v) ? v.map(x => (typeof x === 'string' ? x : JSON.stringify(x))) : []);
  return { ...readReviewProof(j), verdict: j.verdict, ...(typeof j.fallback === 'string' ? { fallback: j.fallback } : {}), reviewer: typeof j.reviewer === 'string' ? j.reviewer : '', security: t?.securityFindings ?? [], mustFix: strs(j.mustFix), shouldFix: strs(j.shouldFix) };
}

/** The triage file the land graph reads (src/cli/land-graph-cli.ts readTerraReview): a clear round of a non-PASS/WARN verdict. */
export function writeTriageFile(dir: string, pr: number, head: string, row: VerdictRow, by: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(triagePath(dir, pr, head), JSON.stringify({ verdict: 'clear', headCommit: head, by, reviewer: row.reviewer,
      reviewVerdict: row.verdict, rejected: row.rejected, edge: row.edge, at: row.at }));
    return true;
  } catch { return false; }
}

export interface ReviewLoopLiveIo {
  now?: () => number;
  slotRoot?: string;
  reviewCap?: () => number | null;
  resolveRepo?: () => { root: string | null; slug: string | null };
  runGh?: (args: string[], opts?: { cwd?: string; env?: NodeJS.ProcessEnv }) => { ok: boolean; stdout: Buffer | string };
  spawnReview?: (
    args: readonly string[],
    opts: { cwd?: string; detached: boolean; stdio: ['ignore', number, number]; env: NodeJS.ProcessEnv },
  ) => { pid?: number; unref: () => void };
}

export function liveReviewLoopDeps(env: BodyEnv, io: ReviewLoopLiveIo = {}): ReviewLoopDeps {
  const { getElanousConfigDir } = require('../../elanous-config-dir.js') as typeof import('../../elanous-config-dir.js');
  const { homedir } = require('node:os') as typeof import('node:os');
  const { ReviewSlotLedger } = require('../../agent-substrate/review-runner-guard.js') as typeof import('../../agent-substrate/review-runner-guard.js');
  const resolveRepo = (trainRepo?: string): { root: string | null; slug: string | null } => {
    const { resolveLandRepo } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
    // The queued checkout's origin identifies the repository even when the launcher supplies no GH_REPO.
    if (trainRepo) return resolveLandRepo({ defaultRoot: trainRepo, env: { ...process.env, GH_REPO: undefined } });
    if (io.resolveRepo) return io.resolveRepo();
    const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
    return resolveLandRepo({ defaultRoot: HQ_REPO_DIR });
  };
  const resultsDir = () => join(getElanousConfigDir(), 'review-results');
  const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const root = io.slotRoot ?? process.env.ELANOUS_REVIEW_SLOT_ROOT ?? join(homedir(), 'elanous-hq/seat-state/OP/review-acp-slots');
  const ledgerDeps = { root, stateRoot: env.stateRoot, capOverride: io.reviewCap, now: io.now ?? Date.now, host: hostname(), pid: process.pid, pidAlive };
  const capNow = (): number | null => { const c = new ReviewSlotLedger(ledgerDeps).cap(); return 'cap' in c ? c.cap : null; };
  const ledger = () => new ReviewSlotLedger(ledgerDeps);
  const identities = new Map<string, ReturnType<typeof createReceiptIdentity>>();
  const identityFor = (trainRepo?: string) => {
    const repo = resolveRepo(trainRepo).root;
    if (!repo) return null;
    let identity = identities.get(repo);
    if (!identity) { identity = createReceiptIdentity({ git: gitAt(repo), policy: loadReceiptIdentityPolicy }); identities.set(repo, identity); }
    return identity;
  };
  return {
    identityKey(_pr, head, trainRepo) {
      try {
        const identity = identityFor(trainRepo)?.of(head);
        if (!identity?.ok) return null;
        return loadReceiptIdentityPolicy().ownChangeLinesEqual ? identity.lines : identity.patchId;
      } catch { return null; }
    },
    sameIdentity(_pr, oldHead, newHead, verdict, trainRepo) {
      try {
        const identity = identityFor(trainRepo);
        if (!identity) return false;
        return verdict ? identity.carries(verdict.toLowerCase() === 'fail' ? 'review-fail' : 'review-clear', oldHead, newHead).same
          : identity.same(oldHead, newHead).same;
      } catch { return false; }
    },
    landRows() {
      const p = join(env.stateRoot, 'land-graph', 'ledger.jsonl');
      try {
        if (!existsSync(p)) return null;
        const size = statSync(p).size; const fd = openSync(p, 'r');
        try {
          const len = Math.min(size, LEDGER_TAIL_BYTES); const buf = Buffer.alloc(len);
          readSync(fd, buf, 0, len, size - len);
          const lines = buf.toString('utf8').split('\n'); if (size > len) lines.shift();
          return lines.flatMap(l => { try { return l ? [JSON.parse(l) as Record<string, unknown>] : []; } catch { return []; } });
        } finally { closeSync(fd); }
      } catch { return null; }
    },
    decide(pr, authorFamilies) {
      // RES-LLM-ALLOC-UNDER-GUARDIAN: read Guardian's allocation ledger first (0 autonomous selection).
      const alloc = readLlmAllocationLedger(env.stateRoot, { consumer: 'REVIEW-LOOP', recordAudit: true });
      if (alloc.ok) return decideReviewFromAllocation(alloc.snapshot, pr);
      if (!alloc.missing) {
        return {
          pr,
          primary: 'claude-acp',
          reviewer: null,
          order: [],
          fallback: [],
          blocked: { terra: alloc.error, 'claude-acp': alloc.error, 'gemini-acp': alloc.error, grok: alloc.error },
          claudeAccount: null,
          env: {},
          slot: 0,
          total: 1,
          fingerprint: `reviewer=none · primary=claude-acp · mix=terra:0/claude-acp:50/gemini-acp:50 · slot=0/1 · pr=${pr}`,
          line: `[llm-alloc] #${pr} fail-closed: ${alloc.error}`,
        };
      }
      const { liveReviewDecision } = require('../../kit/review-mix/live.js') as typeof import('../../kit/review-mix/live.js');
      return liveReviewDecision(pr, { stateRoot: env.stateRoot, ...(authorFamilies !== undefined ? { authorFamilies } : {}) });
    },
    judgeRequests() {
      const rio = liveReviewIo(env.stateRoot);
      if (!rio) return [];
      const read = rio.store.read();
      if (!read.ok) return [];
      const { projectReviewLedger } = require('../../kit/stage-ledger/review.js') as typeof import('../../kit/stage-ledger/review.js');
      return judgeRequestWaits(projectReviewLedger(read.rows));
    },
    landQueueP0() {
      try {
        const rows = parseQueue(readFileSync(landTrainQueuePath(env.stateRoot), 'utf8'));
        return new Set(rows.filter(row => /^p0\b/u.test(row.note)).map(row => row.pr));
      } catch { return null; }
    },
    trainRequests(nowMs, maxAgeMin) {
      const rio = liveReviewIo(env.stateRoot);
      if (!rio) return [];
      const read = rio.store.read();
      if (!read.ok) return [];
      const { projectReviewLedger } = require('../../kit/stage-ledger/review.js') as typeof import('../../kit/stage-ledger/review.js');
      return trainRequestWaits(projectReviewLedger(read.rows), nowMs, maxAgeMin);
    },
    overCap(pr, head) {
      // The review door's own word (self-review-cli writes review-loop-breaker-<PR>.json when it refuses a head over r5) ⊕ the OP list
      // it reads (traffic.json reviewOverCapAllow) — no second count of review rounds here.
      let lock: { head?: unknown; reason?: unknown } | null;
      try { lock = JSON.parse(readFileSync(join(resultsDir(), `review-loop-breaker-${pr}.json`), 'utf8')) as { head?: unknown; reason?: unknown } | null; } catch { return null; }
      if (!lock || lock.reason !== 'review-cap-exceeded' || typeof lock.head !== 'string' || lock.head.toLowerCase() !== head.toLowerCase()) return null;
      const { readOpReviewOverCapAllow } = require('../../agent-substrate/self-review-cli.js') as typeof import('../../agent-substrate/self-review-cli.js');
      if (readOpReviewOverCapAllow()?.includes(pr)) return null;
      return 'r5 리뷰 상한 초과 · OP 허용 목록(traffic.json reviewOverCapAllow) 밖';
    },
    authorFamilies(pr, head, trainRepo) {
      // One `gh pr view` per PR×head (gh door), cached under the agent home — a later head (another hand's commits) is read again.
      // A failed read or an unreadable policy = null → the loop holds that PR this tick (fail closed), never «unknown author».
      const home = agentHome(env.stateRoot, env.card.id); const cacheFile = join(home, 'pr-authors.json');
      const key = `${pr}@${head.slice(0, 12)}`;
      let cache: Record<string, { branch: string; commits: string }> = {};
      try { cache = JSON.parse(readFileSync(cacheFile, 'utf8')) as typeof cache; } catch { cache = {}; }
      let src = cache[key];
      if (!src) {
        const { ghInvocation } = require('../../cli/land-graph-cli.js') as typeof import('../../cli/land-graph-cli.js');
        const repo = resolveRepo(trainRepo);
        const inv = ghInvocation(['pr', 'view', String(pr), '--json', 'headRefName,commits'], repo);
        const ghOpts = {
          ...(inv.cwd ? { cwd: inv.cwd } : {}),
          ...(repo.slug ? { env: { ...process.env, GH_REPO: repo.slug } } : {}),
        };
        const r = io.runGh
          ? io.runGh(inv.args, ghOpts)
          : (require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js')).runGhCliWithResult(inv.args, ghOpts);
        if (!r.ok) return null;
        try {
          const j = JSON.parse(String(r.stdout ?? '')) as { headRefName?: string; commits?: Array<{ messageHeadline?: string; messageBody?: string }> };
          src = { branch: String(j.headRefName ?? ''), commits: (j.commits ?? []).map(c => `${c.messageHeadline ?? ''}\n${c.messageBody ?? ''}`).join('\n').slice(0, 20_000) };
        } catch { return null; }
        cache[key] = src;
        try {
          mkdirSync(home, { recursive: true }); const tmp = `${cacheFile}.${process.pid}.tmp`;
          writeFileSync(tmp, JSON.stringify(Object.fromEntries(Object.entries(cache).slice(-300)))); renameSync(tmp, cacheFile);
        } catch { /* next tick re-reads */ }
      }
      const { authorFamilies, loadReviewMixPolicy } = require('../../kit/review-mix/index.js') as typeof import('../../kit/review-mix/index.js');
      try { return authorFamilies(src, loadReviewMixPolicy()); } catch { return null; }
    },
    freeSlots() {
      const cap = capNow(); if (cap === null) return null;
      let occupied = 0;
      try { occupied = readdirSync(root).filter(n => /^\d+\.d$/u.test(n)).length; } catch { occupied = 0; }
      return Math.max(0, cap - occupied);
    },
    result: (pr, head) => readReviewResultView(resultsDir(), pr, head),
    alive: pidAlive,
    logTail(path) { try { const t = readFileSync(path, 'utf8'); return t.slice(-4000); } catch { return ''; } },
    start(pr, head, reviewer, log, opts) {
      const a = ledger().acquire({ pr: String(pr), head, seat: env.card.address, engine: reviewer });
      if (a.status !== 'acquired') return { ok: false, why: `slot ${a.status}` };
      const { loadReviewMixPolicy, reviewerModel } = require('../../kit/review-mix/index.js') as typeof import('../../kit/review-mix/index.js');
      const { selfReviewArgsFor } = require('../../llm-route/route-cli.js') as typeof import('../../llm-route/route-cli.js');
      let args: string[]; let extraEnv: Record<string, string> = {};
      try {
        const policy = loadReviewMixPolicy();
        args = selfReviewArgsFor({ engine: policy.reviewers[reviewer].engine, model: reviewerModel(reviewer, policy) } as Parameters<typeof selfReviewArgsFor>[0]);
        if (opts?.full) args = [...args, '--full'];
        if (reviewer === 'claude-acp') {
          const decision = this.decide(pr, opts?.authorFamilies);
          extraEnv = { ...decision.env, ELANOUS_REVIEW_TERRA_ALLOWED: decision.blocked.terra ? '0' : '1' };
        }
        // JUD-KINGDOM-LOOP-TAKEOVER: a security-only judgment carries the judge-standards instruction (security4.review_request.context)
        if (opts?.scope === 'security-4') {
          const { loadJudgeStandards } = require('../../kit/judge-standards/index.js') as typeof import('../../kit/judge-standards/index.js');
          const ctxText = loadJudgeStandards().security4.reviewRequest?.context;
          if (ctxText) args = [...args, '--context-text', ctxText];
        }
      } catch (e) { ledger().release(a.token, { refused: String(e) }); return { ok: false, why: `reviewer args: ${e instanceof Error ? e.message : String(e)}` }; }
      if (args.some(x => /glm|z-?ai|zhipu/iu.test(x))) { ledger().release(a.token, { refused: 'forbidden reviewer' }); return { ok: false, why: 'forbidden reviewer (GLM)' }; }
      let fd: number;
      try { fd = openSync(log, 'a'); }
      catch (e) { ledger().release(a.token, { refused: String(e) }); return { ok: false, why: `log open: ${e instanceof Error ? e.message : String(e)}` }; }
      let pid: number | undefined;
      try {
        const repo = resolveRepo(opts?.trainRepo);
        if (opts?.trainRepo && (!repo.root || !repo.slug)) {
          const why = 'Land train checkout is missing or has no GitHub origin';
          ledger().release(a.token, { refused: why });
          return { ok: false, why };
        }
        const spawnOpts = {
          detached: true,
          stdio: ['ignore', fd, fd] as ['ignore', number, number],
          ...(repo.root ? { cwd: repo.root } : {}),
          env: { ...process.env, ...extraEnv, ...(repo.slug ? { GH_REPO: repo.slug } : {}), ELANOUS_REVIEW_SLOT_TOKEN: a.token },
        };
        const child = io.spawnReview
          ? io.spawnReview(['self', 'review', String(pr), '--json', ...args], spawnOpts)
          : (require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js')).spawnElanous(['self', 'review', String(pr), '--json', ...args], spawnOpts);
        pid = child.pid;
        if (!pid) { ledger().release(a.token, { refused: 'spawn failed' }); return { ok: false, why: 'spawn failed' }; }
        child.unref();
        try { writeFileSync(`${log}.cmd`, `self review ${pr} --json ${args.join(' ')}\n`); }
        catch (e) { console.error(`review-loop: command record ${log}.cmd failed: ${String(e)}`); }
        return { ok: true, token: a.token, pid };
      } catch (e) {
        // Once spawned, keep the token and return the pid so the loop tracks the live child.
        if (pid) { console.error(`review-loop: post-spawn setup failed: ${String(e)}`); return { ok: true, token: a.token, pid }; }
        ledger().release(a.token, { refused: String(e) });
        return { ok: false, why: `spawn failed: ${e instanceof Error ? e.message : String(e)}` };
      } finally { try { closeSync(fd); } catch { /* Do not lose a spawned child's identity. */ } }
    },
    release(token, outcome) { if (token) ledger().release(token, outcome); },
    heartbeat(token) { if (token) ledger().heartbeat(token); },
    stop(pid) { try { process.kill(pid, 'SIGTERM'); return true; } catch { return false; } },
    writeTriage: (pr, head, row) => writeTriageFile(resultsDir(), pr, head, row, `loop:${env.card.id}`),
    post: (key, to, body, kind) => (require('../live.js') as typeof import('../live.js')).livePostResult(env.stateRoot, env.card, env.card.id)(key, to, body, kind),
  };
}
