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
//    verdict row ⊕ triage file the land graph reads) · `waiver-card` (one mail to the L0 per PR head).
//
// 세 얼굴: 관측 = <home>/review-loop.json (runs · overload streaks · retries · verdict rows · picks · KPI review_waiting) ⊕
//          <home>/verdicts.jsonl ⊕ the tick report / 판단 근거 = review-mix.yaml ⊕ agent.yaml policies / 수복과 인계 = overload ×2 →
//          the other half · no result in no_result_min → that run stopped (exact pid) and retried once · again → incident to the L0.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import { agentHome } from '../memory.js';
import { pn } from '../policy-context.js';
import type { ReviewDecision, Reviewer } from '../../kit/review-mix/index.js';
import {
  overloadedNow, pickReviewer, planReviewTick, readReviewLoopState, reviewLoopPolicy, reviewWaitsFromLedger, runKey, runState, triageReview,
  verdictClears, writeReviewLoopState, type ReviewLoopState, type ReviewResultView, type ReviewWait, type RunRow, type RunState, type Step, type VerdictRow,
} from '../../kit/review-loop/index.js';
import { assignReview, recordReviewResult, requestReview, startReviewRun } from '../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../kit/stage-ledger/review-live.js';

export const REVIEW_LOOP_KIND = 'review-loop.observe';

export interface ReviewLoopDeps {
  /** The land graph ledger rows (tail is enough · null = unreadable). */
  landRows(): ReadonlyArray<Record<string, unknown>> | null;
  /** The mix decision for a PR (kit/review-mix liveReviewDecision). */
  decide(pr: number): ReviewDecision;
  /** Free review slots now (cap − occupied) · null = cap unknown. */
  freeSlots(): number | null;
  /** The saved completed review of this exact head · null = none yet. */
  result(pr: number, head: string): ReviewResultView | null;
  alive(pid: number): boolean;
  logTail(path: string): string;
  /** Acquire one slot and start the review detached · the slot token and child pid, or why not. */
  start(pr: number, head: string, reviewer: Reviewer, log: string): { ok: true; token: string | null; pid: number } | { ok: false; why: string };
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
  const results = new Map<string, ReviewResultView | null>();
  const resultOf = (pr: number, head: string): ReviewResultView | null => {
    const k = runKey(pr, head);
    if (!results.has(k)) results.set(k, deps.result(pr, head));
    return results.get(k) ?? null;
  };

  const observe = (ctx: { now: Date }): Observation => {
    const policy = reviewLoopPolicy(pn);
    st = readReviewLoopState(home); results.clear(); steps = [];
    const rows = deps.landRows();
    if (!rows) return { kpi: null, subjects: [], facts: ['착지 그래프 원장을 읽지 못했다 — review-required 목록 없음'], unreadable: 'land-graph ledger unreadable (src/loop-agent/v3/review-loop-kind.ts observe)' };
    waits = reviewWaitsFromLedger(rows as Parameters<typeof reviewWaitsFromLedger>[0]);
    // REVIEW-STAGE-ONE-LEDGER: record requested PR×head entries in the ONE review stage ledger (owner = REVIEW-LOOP).
    try {
      const rio = liveReviewIo(env.stateRoot);
      if (rio) {
        for (const w of waits) requestReview(rio, { pr: w.pr, head: w.head, actor: env.card.address, via: 'review-loop', reason: 'land-graph review-required' }, ctx.now);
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
    const plan = planReviewTick({ waits, state: st, runStates, hasResult: (pr, head) => resultOf(pr, head) !== null, free,
      decide: pr => pickReviewer(deps.decide(pr), overloaded), policy });
    steps = plan.steps;
    const running = [...runStates.values()].filter(s => s === 'running').length;
    st.kpi = { review_waiting: plan.waiting, running, cap: free === null ? null : free + running };
    for (const inc of plan.incidents) st.incidents.push(inc.key.replace(/^review-loop:no-result:/u, ''));
    writeReviewLoopState(home, st);
    const subjects: Subject[] = steps.map(s => ({ id: s.target, kind: s.action, summary: s.why.slice(0, 160) }));
    return {
      kpi: plan.waiting, subjects,
      facts: [
        `review-required ${waits.length} · 진행 ${running} · 빈 슬롯 ${free ?? '모름'} · 대기 ${plan.waiting}${overloaded.size ? ` · 과부하 제외 ${[...overloaded].join(',')}` : ''}`,
        ...plan.lines.slice(0, 8),
      ],
      ...(plan.incidents.length ? { incidents: plan.incidents.map(x => ({ key: x.key, owner: env.card.supervisor, detail: x.detail, severity: 'P2', refs: [x.key] })) } : {}),
    };
  };

  const plan: AgentBody['plan'] = (): PlannedAction[] => steps.map(s => ({ action: s.action, target: s.target, why: s.why }));
  const stepOf = <A extends Step['action']>(action: A, target: string): Extract<Step, { action: A }> | undefined =>
    steps.find(s => s.action === action && s.target === target) as Extract<Step, { action: A }> | undefined;

  const actions: AgentBody['actions'] = {
    review: {
      describe: '리뷰 슬롯 하나를 잡고 혼합 정책이 고른 리뷰어로 `eln self review <PR> --json` 을 띄운다(분리 실행 · 결과 = review-results/pr-<PR>-<head12>.json · 착지 그래프가 읽는다)',
      run: (target, ctx): ActionResult => {
        const s = stepOf('review', target);
        if (!s) return { ok: false, line: `${target}: 방금 판정의 리뷰가 아니다` };
        mkdirSync(join(home, 'runs'), { recursive: true });
        const log = join(home, 'runs', `${target.replace('@', '-')}-${ctx.now.getTime()}.log`);
        const r = deps.start(s.pr, s.head, s.reviewer, log);
        if (!r.ok) return { ok: true, line: `#${s.pr} 리뷰 시작 안 함 — ${r.why} (다음 틱)` };
        st = readReviewLoopState(home);
        const attempt = (st.retries[target] ?? 0) + 1;
        st.runs.push({ pr: s.pr, head: s.head, reviewer: s.reviewer, token: r.token, pid: r.pid, startedAt: ctx.now.toISOString(), attempt, log });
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
        return { ok: true, line: `#${s.pr} @${s.head.slice(0, 12)} 리뷰 시작 · reviewer=${s.reviewer} · pid ${r.pid}`, undo: `pid ${r.pid} 정지 ⊕ 슬롯 반납` };
      },
    },
    settle: {
      describe: '끝난 리뷰를 정리 — 슬롯 반납 · 결과 판정(보안 4종 실결함 = 필수 → 작성자 · 그 밖 = 과한 지적 리젝 ⊕ 엣지 FU 분류) · 판정 줄 · 과부하 연속 집계 · 결과 없는 리뷰는 재시도 집계',
      run: (target, ctx): ActionResult => {
        const s = stepOf('settle', target);
        if (!s) return { ok: false, line: `${target}: 방금 판정의 정리가 아니다` };
        st = readReviewLoopState(home);
        const run = s.run; const at = ctx.now.toISOString();
        if (s.state === 'stalled' && run.pid !== null) deps.stop(run.pid);
        deps.release(run.token, { by: `loop:${env.card.id}`, state: s.state, reviewer: run.reviewer });
        st.runs = st.runs.filter(r => runKey(r.pr, r.head) !== target);
        let line: string;
        if (s.state === 'done') {
          const res = resultOf(run.pr, run.head)!;
          const t = triageReview(res);
          const row: VerdictRow = { at, pr: run.pr, head: run.head, reviewer: res.reviewer || run.reviewer, verdict: res.verdict, disposition: t.disposition, must: t.must, edge: t.edge, rejected: t.rejected };
          st.settled[target] = row;
          st.overload[run.reviewer] = { streak: 0, lastAt: at };
          appendVerdict(home, row);
          const wrote = t.disposition === 'clear' && !verdictClears(res.verdict) ? deps.writeTriage(run.pr, run.head, row) : null;
          // REVIEW-STAGE-ONE-LEDGER: record completed result in the ONE review stage ledger.
          try {
            const rio = liveReviewIo(env.stateRoot);
            if (rio) {
              recordReviewResult(rio, {
                pr: run.pr, head: run.head, actor: env.card.address, via: 'review-loop', reviewer: row.reviewer,
                reviewed: true, verdict: res.verdict, disposition: t.disposition, must: t.must, edge: t.edge,
                rejected: t.rejected, securityFindings: res.security,
              }, ctx.now);
            }
          } catch { /* fail-soft */ }
          line = `#${run.pr} ${res.verdict} by ${row.reviewer} → ${t.disposition === 'clear' ? `종료(보안 지적 없음${t.rejected.length ? ` · 리젝 ${t.rejected.length}` : ''}${t.edge.length ? ` · 엣지 FU ${t.edge.length}` : ''}${wrote === null ? '' : wrote ? ' · 판정 파일' : ' · 판정 파일 실패'})` : `필수 ${t.must.length} → 작성자(착지 그래프 security-finding 카드)`}`;
        } else if (s.state === 'overload') {
          const prev = st.overload[run.reviewer]?.streak ?? 0;
          st.overload[run.reviewer] = { streak: prev + 1, lastAt: at };
          try {
            const rio = liveReviewIo(env.stateRoot);
            if (rio) recordReviewResult(rio, { pr: run.pr, head: run.head, actor: env.card.address, via: 'review-loop', reviewer: run.reviewer, reviewed: false, verdict: null, overload: true, failureReason: 'provider overload' }, ctx.now);
          } catch { /* fail-soft */ }
          line = `#${run.pr} ${run.reviewer} 과부하 ${prev + 1}회 연속`;
        } else {
          st.retries[target] = (st.retries[target] ?? 0) + 1;
          try {
            const rio = liveReviewIo(env.stateRoot);
            if (rio) recordReviewResult(rio, { pr: run.pr, head: run.head, actor: env.card.address, via: 'review-loop', reviewer: run.reviewer, reviewed: false, verdict: null, failed: true, failureReason: s.state }, ctx.now);
          } catch { /* fail-soft */ }
          line = `#${run.pr} ${run.reviewer} 결과 없음(${s.state}) · 재시도 집계 ${st.retries[target]}`;
        }
        writeReviewLoopState(home, st);
        return { ok: true, line };
      },
    },
    'waiver-card': {
      describe: '리뷰어가 모두 막힘(Terra·Claude ACP 막힘 ⊕ grok 사용량 상한 이상) — 판정국 델타 waiver 카드 한 장을 L0(JUD)에 · PR head 당 1회',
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
  return { observe, plan, actions };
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
  return { verdict: j.verdict, reviewer: typeof j.reviewer === 'string' ? j.reviewer : '', security: t?.securityFindings ?? [], mustFix: strs(j.mustFix), shouldFix: strs(j.shouldFix) };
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

export function liveReviewLoopDeps(env: BodyEnv): ReviewLoopDeps {
  const { getElanousConfigDir } = require('../../elanous-config-dir.js') as typeof import('../../elanous-config-dir.js');
  const { homedir } = require('node:os') as typeof import('node:os');
  const { ReviewSlotLedger } = require('../../agent-substrate/review-runner-guard.js') as typeof import('../../agent-substrate/review-runner-guard.js');
  const resultsDir = () => join(getElanousConfigDir(), 'review-results');
  const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const capFile = process.env.ELANOUS_REVIEW_CAP_FILE ?? join(homedir(), 'elanous-hq/seat-state/K-EAST/tools/heavy-slot-review-cap.txt');
  const root = process.env.ELANOUS_REVIEW_SLOT_ROOT ?? join(homedir(), 'elanous-hq/seat-state/OP/review-acp-slots');
  // STAGE-SLOTS-AUTO (#41001): the guardian's review cap when fresh, else the K-EAST cap file (ReviewSlotLedger.cap — the same
  // source scripts/review-runner-guard.ts uses), so the loop never runs more reviews than the guardian allows.
  const guardianCap = (): number | null => {
    try { return (require('../../kit/stage-slots/live.js') as typeof import('../../kit/stage-slots/live.js')).liveReviewSlots()?.cap ?? null; } catch { return null; }
  };
  const ledgerDeps = { root, capFile, capOverride: guardianCap, now: () => Date.now(), host: hostname(), pid: process.pid, pidAlive };
  const capNow = (): number | null => { const c = new ReviewSlotLedger(ledgerDeps).cap(); return 'cap' in c ? c.cap : null; };
  const ledger = () => new ReviewSlotLedger(ledgerDeps);
  return {
    landRows() {
      const p = join(env.stateRoot, 'land-graph', 'ledger.jsonl');
      try {
        if (!existsSync(p)) return [];
        const size = statSync(p).size; const fd = openSync(p, 'r');
        try {
          const len = Math.min(size, LEDGER_TAIL_BYTES); const buf = Buffer.alloc(len);
          readSync(fd, buf, 0, len, size - len);
          const lines = buf.toString('utf8').split('\n'); if (size > len) lines.shift();
          return lines.flatMap(l => { try { return l ? [JSON.parse(l) as Record<string, unknown>] : []; } catch { return []; } });
        } finally { closeSync(fd); }
      } catch { return null; }
    },
    decide(pr) {
      const { liveReviewDecision } = require('../../kit/review-mix/live.js') as typeof import('../../kit/review-mix/live.js');
      return liveReviewDecision(pr, { stateRoot: env.stateRoot });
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
    start(pr, head, reviewer, log) {
      const a = ledger().acquire({ pr: String(pr), head, seat: env.card.address, engine: reviewer });
      if (a.status !== 'acquired') return { ok: false, why: `slot ${a.status}` };
      const { loadReviewMixPolicy, reviewerModel } = require('../../kit/review-mix/index.js') as typeof import('../../kit/review-mix/index.js');
      const { selfReviewArgsFor } = require('../../llm-route/route-cli.js') as typeof import('../../llm-route/route-cli.js');
      let args: string[]; let extraEnv: Record<string, string> = {};
      try {
        const policy = loadReviewMixPolicy();
        args = selfReviewArgsFor({ engine: policy.reviewers[reviewer].engine, model: reviewerModel(reviewer, policy) } as Parameters<typeof selfReviewArgsFor>[0]);
        if (reviewer === 'claude-acp') extraEnv = { ...this.decide(pr).env };
      } catch (e) { ledger().release(a.token, { refused: String(e) }); return { ok: false, why: `reviewer args: ${e instanceof Error ? e.message : String(e)}` }; }
      if (args.some(x => /glm|z-?ai|zhipu/iu.test(x))) { ledger().release(a.token, { refused: 'forbidden reviewer' }); return { ok: false, why: 'forbidden reviewer (GLM)' }; }
      const fd = openSync(log, 'a');
      try {
        const { spawnElanous } = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
        const child = spawnElanous(['self', 'review', String(pr), '--json', ...args], { detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, ...extraEnv, ELANOUS_REVIEW_SLOT_TOKEN: a.token } });
        child.unref();
        if (!child.pid) { ledger().release(a.token, { refused: 'spawn failed' }); return { ok: false, why: 'spawn failed' }; }
        writeFileSync(`${log}.cmd`, `self review ${pr} --json ${args.join(' ')}\n`);
        return { ok: true, token: a.token, pid: child.pid };
      } finally { closeSync(fd); }
    },
    release(token, outcome) { if (token) ledger().release(token, outcome); },
    heartbeat(token) { if (token) ledger().heartbeat(token); },
    stop(pid) { try { process.kill(pid, 'SIGTERM'); return true; } catch { return false; } },
    writeTriage: (pr, head, row) => writeTriageFile(resultsDir(), pr, head, row, `loop:${env.card.id}`),
    post: (key, to, body, kind) => (require('../live.js') as typeof import('../live.js')).livePostResult(env.stateRoot, env.card, env.card.id)(key, to, body, kind),
  };
}
