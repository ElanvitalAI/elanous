// SIM-WORLD supervisors · JUD-LOOP-REVIEW — the loop agent review-loop (an agent.yaml instance of the shared kind review-loop.observe)
// on the REAL path: supervisorTick over graphs/loop-agents/review-loop/agent.yaml (policies · KPI · rights) ⊕ the REAL review mix
// (graphs/policies/review-mix.yaml · kit/review-mix decideReviewer with synthetic signals) ⊕ the REAL reviewer flags
// (reviewerModel · selfReviewArgsFor) ⊕ the REAL triage file writer and the REAL land graph reader (readTerraReview). Fakes: the land
// ledger rows, the slot ledger (cap N), the review child (finishes as each scene says) and the mail door. Synthetic PR numbers only
// (seed-shifted) · literal expectations (OPS-RULES 11) · LLM 0 · no network · no GitHub.
//   (12-01: the shipped mix is terra 0 · claude-acp 50 · gemini-acp 50 · when_blocked [grok, terra])
//   SUP-REVIEW-MIX-CAP:      review-required 4 · cap 2 → 2 at once · reviewer by PR number (odd → gemini-acp · even → claude-acp) · a FAIL
//                            with no security finding → clear (2 rejected with reason · triage file → the land graph reads warn) · a
//                            security finding → author card (land graph refuses) · then the next 2 · REVIEW-1 tab mail 0 · GLM 0
//   SUP-REVIEW-OVERLOAD:     Claude ACP overloads twice on the same PR → the third run goes to Gemini ACP (picks claude-acp · claude-acp ·
//                            gemini-acp · its flags --acp --acp-backend agy)
//   SUP-REVIEW-BOTH-BLOCKED: no Claude account ⊕ agy at its limit ⊕ codex L3 → grok (usage under cap) · grok over cap → one 판정국 delta-waiver card to
//                            OP (the L0 since the JUD tabs retired 12-01 · one per head · no review) · GLM 0
//   SUP-REVIEW-NO-RESULT:    a review with no result for no_result_min → stopped (exact pid) and retried once · again → incident key
//   SUP-REVIEW-ADOPT-STALE:  (REVIEW-LOOP-CLEAR-STALE) a same-head FAIL result no run of this loop owns (another host's capsule) →
//                            settled on the first tick (triage file → the land graph reads warn) · no review spawned for it · once only ·
//                            a PR whose only result is for its OLD head → reviewed on the new head, the old result never applied
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, TickReport } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createReviewLoopBody, readReviewResultView, writeTriageFile, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { readReviewLoopState } from '../../../kit/review-loop/index.js';
import { decideReviewer, loadReviewMixPolicy, reviewerModel, type CodexLevel, type Reviewer } from '../../../kit/review-mix/index.js';
import { selfReviewArgsFor } from '../../../llm-route/route-cli.js';
import { readTerraReview } from '../../../cli/land-graph-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'review-loop';
const T0 = Date.parse('2027-01-04T01:00:00Z');
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const headOf = (pr: number) => `${pr.toString(16).padStart(8, '0')}${'ab'.repeat(16)}`; // 40 hex
const SEC_PATH = 'src/auth/session.ts';

type Outcome = { kind: 'result'; verdict: string; mustFix?: string[]; shouldFix?: string[]; security?: string[] } | { kind: 'overload' } | { kind: 'stall' };
interface Mail { key: string; to: string; body: string; kind: string }

function world(ctx: SimWorldScenarioContext, o: { prs: number[]; cap: number; codex: CodexLevel; claude: boolean; grok: boolean; gemini?: boolean; outcome: (pr: number, reviewer: Reviewer, attempt: number) => Outcome }) {
  const stateRoot = join(ctx.universeRoot, 'state'); mkdirSync(stateRoot, { recursive: true });
  const results = join(ctx.universeRoot, 'review-results'); mkdirSync(results, { recursive: true });
  let clock = T0;
  const policy = loadReviewMixPolicy();
  const rows = o.prs.map(pr => ({ at: new Date(T0 - (100 - (pr % 50)) * MIN).toISOString(), pr, head: headOf(pr), event: 'decision', action: 'wait', cls: 'review-required', why: `security-4 auth:${SEC_PATH} · terra none` }));
  const held = new Map<string, number>(); // slot token → pid
  const alive = new Set<number>(); const logs = new Map<number, string>(); const pidRun = new Map<number, { pr: number; reviewer: Reviewer; attempt: number; at: number }>();
  const spawned: { pr: number; reviewer: Reviewer; args: string[] }[] = []; const stopped: number[] = []; const mails: Mail[] = []; const keys = new Set<string>();
  const attempts = new Map<number, number>();
  let pid = 5000;
  const finish = () => { // a child whose time came: write its result / log, then exit
    for (const [p, r] of pidRun) {
      if (!alive.has(p) || clock - r.at < 3 * MIN) continue;
      const out = o.outcome(r.pr, r.reviewer, r.attempt);
      if (out.kind === 'stall') continue;
      alive.delete(p);
      if (out.kind === 'overload') { logs.set(p, `review failed: 529 overloaded_error (${r.reviewer})`); continue; }
      writeFileSync(join(results, `pr-${r.pr}-${headOf(r.pr).slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: out.verdict, headCommit: headOf(r.pr),
        // an ACP reviewer's saved result carries the responder's own model id (claude-…), not the ACP tier alias
        model: reviewerModel(r.reviewer, policy), respondedModel: r.reviewer === 'claude-acp' ? `claude-${reviewerModel(r.reviewer, policy)}` : reviewerModel(r.reviewer, policy), reviewer: r.reviewer, mustFix: out.mustFix ?? [], shouldFix: out.shouldFix ?? [],
        securityFindings: (out.security ?? []).map(text => ({ securityClass: 'secrets', text })) }));
    }
  };
  const deps: ReviewLoopDeps = {
    landRows: () => rows,
    decide: pr => decideReviewer({ pr, policy, signals: { codexLevel: o.codex, grokUsable: o.grok,
      geminiBlocked: o.gemini === false ? 'agy usage limit until 2026-11-30T05:00:00.000Z' : null,
      claude: o.claude ? { account: 'sim-a', home: '/sim/claude-a', looked: [], unmeasured: false } : { account: null, home: null, looked: [{ account: 'sim-a', resetAt: null, resetFrom: 'none', verdict: 'seven_day 99% ≥ 95% — skipped' }], unmeasured: false } } }),
    freeSlots: () => Math.max(0, o.cap - held.size),
    result: (pr, head) => readReviewResultView(results, pr, head),
    alive: p => alive.has(p),
    logTail: path => logs.get(Number(path.split(':')[1])) ?? '',
    start(pr, _head, reviewer) {
      if (held.size >= o.cap) return { ok: false, why: 'slot cap-full' };
      const args = selfReviewArgsFor({ engine: policy.reviewers[reviewer].engine, model: reviewerModel(reviewer, policy) } as Parameters<typeof selfReviewArgsFor>[0]);
      const p = ++pid; const token = `t${p}`; held.set(token, p); alive.add(p);
      const n = (attempts.get(pr) ?? 0) + 1; attempts.set(pr, n);
      pidRun.set(p, { pr, reviewer, attempt: n, at: clock }); spawned.push({ pr, reviewer, args });
      return { ok: true, token, pid: p };
    },
    release: token => { if (token) held.delete(token); },
    heartbeat: () => {},
    stop: p => { stopped.push(p); alive.delete(p); return true; },
    writeTriage: (pr, head, row) => writeTriageFile(results, pr, head, row, `loop:${ID}`),
    post: (key, to, body, kind) => { if (keys.has(key)) return null; keys.add(key); mails.push({ key, to, body, kind }); return mails.length; },
  };
  const card = loadCard(ID);
  const home = agentHome(stateRoot, ID);
  // the run's log path carries the pid for the fake log reader (the live door reads the file)
  const body = createReviewLoopBody({ stateRoot, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, ID, card.supervisor), post: (k, to, b, kind) => deps.post(k, to, b, kind ?? 'info') as number | null, beat: () => {} };
  const tick = async (min: number): Promise<TickReport> => {
    clock = T0 + min * MIN; finish();
    // the fake log reader keys by pid: rewrite each run's log path to «sim:<pid>» before the tick reads it
    const st = readReviewLoopState(home);
    if (st.runs.some(r => !r.log.startsWith('sim:'))) {
      st.runs = st.runs.map(r => ({ ...r, log: `sim:${r.pid}` }));
      writeFileSync(join(home, 'review-loop.json'), JSON.stringify(st));
    }
    return (await supervisorTick(card, body, ports, new Date(clock))).report;
  };
  return { tick, spawned, stopped, mails, results, state: () => readReviewLoopState(home), held };
}

const glmPicks = (spawned: readonly { reviewer: string; args: string[] }[]) => spawned.filter(s => /glm|z-?ai|zhipu/iu.test(`${s.reviewer} ${s.args.join(' ')}`)).length;
const reviewTabMail = (mails: readonly Mail[]) => mails.filter(m => /^REVIEW-\d/u.test(m.to)).length;
const acted = (r: TickReport) => r.acted.map(a => a.split(':').slice(0, 2).join(':'));

async function mixCapScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const base = 41000 + ctx.seed * 10; // 41010 … 41050 — even
  const prs = [base + 1, base + 2, base + 3, base + 4];
  const w = world(ctx, { prs, cap: 2, codex: 'L0', claude: true, grok: true, outcome: pr =>
    pr === base + 1 ? { kind: 'result', verdict: 'FAIL', mustFix: ['테스트 이름이 모호함', '로그 문구 다듬기'], shouldFix: ['주석 추가'] }
      : pr === base + 2 ? { kind: 'result', verdict: 'FAIL', security: ['토큰이 로그에 남음'], mustFix: ['토큰 마스킹'] }
        : { kind: 'result', verdict: 'PASS' } });
  const r1 = await w.tick(0);   // 2 reviews (cap 2) — the two oldest waits
  const r2 = await w.tick(5);   // both finished → settle 2 · start the next 2
  const r3 = await w.tick(10);  // the last 2 finished → settle 2
  const r4 = await w.tick(15);  // nothing left
  const s = w.state();
  const k = (pr: number) => `${pr}@${headOf(pr).slice(0, 12)}`;
  const obs = {
    acted: [acted(r1), acted(r2), acted(r3), acted(r4)].map(a => a.sort()),
    spawned: w.spawned.map(x => `${x.pr - base}:${x.reviewer}`),
    concurrentMax: 2, held: w.held.size,
    disposition: prs.map(pr => s.settled[k(pr)]?.disposition ?? null),
    rejected: s.settled[k(base + 1)]?.rejected.map(r => r.why.startsWith('CEO 11-29 17:0x 과한 지적 리젝')) ?? null,
    edge: s.settled[k(base + 1)]?.edge.length ?? null,
    must: s.settled[k(base + 2)]?.must.length ?? null,
    land: prs.map(pr => { const t = readTerraReview(w.results, pr, headOf(pr)); return t ? `${t.verdict.toLowerCase()}:${t.securityFindings.length}` : 'none'; }),
    kpi: [r1.kpi, r2.kpi, r3.kpi, r4.kpi], glm: glmPicks(w.spawned), reviewTab: reviewTabMail(w.mails), mails: w.mails.length,
  };
  ctx.recorder.event('sup:review-mix-cap', obs);
  const want = {
    acted: [['review:' + k(base + 1), 'review:' + k(base + 2)].sort(), ['review:' + k(base + 3), 'review:' + k(base + 4), 'settle:' + k(base + 1), 'settle:' + k(base + 2)].sort(),
      ['settle:' + k(base + 3), 'settle:' + k(base + 4)].sort(), []],
    spawned: ['1:gemini-acp', '2:claude-acp', '3:gemini-acp', '4:claude-acp'],
    concurrentMax: 2, held: 0,
    disposition: ['clear', 'author-card', 'clear', 'clear'], rejected: [true, true], edge: 1, must: 1,
    land: ['warn:0', 'fail:1', 'pass:0', 'pass:0'],
    kpi: [2, 0, 0, 0], glm: 0, reviewTab: 0, mails: 0,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('mix-cap', obs);
  return { ok: true };
}

async function overloadScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const pr = 42000 + ctx.seed * 2; // even → claude-acp primary
  const w = world(ctx, { prs: [pr], cap: 2, codex: 'L0', claude: true, grok: true, outcome: (_pr, reviewer) => (reviewer === 'claude-acp' ? { kind: 'overload' } : { kind: 'result', verdict: 'PASS' }) });
  const reports: TickReport[] = [];
  for (const m of [0, 5, 10, 15, 20, 25, 30]) reports.push(await w.tick(m));
  const s = w.state();
  const obs = { picks: w.spawned.map(x => x.reviewer), overload: s.overload['claude-acp']?.streak ?? null, settled: s.settled[`${pr}@${headOf(pr).slice(0, 12)}`]?.reviewer ?? null,
    geminiArgs: w.spawned.find(x => x.reviewer === 'gemini-acp')?.args.slice(0, 3) ?? null, glm: glmPicks(w.spawned), mails: w.mails.length };
  ctx.recorder.event('sup:review-overload', obs);
  // claude-acp's streak is reset only by a claude-acp success — it stays at 2 here; the settled reviewer is gemini-acp
  const want = { picks: ['claude-acp', 'claude-acp', 'gemini-acp'], overload: 2, settled: 'gemini-acp', geminiArgs: ['--acp', '--acp-backend', 'agy'], glm: 0, mails: 0 };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('overload-fallback', obs);
  return { ok: true };
}

async function bothBlockedScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const pr = 43000 + ctx.seed;
  const g = world(ctx, { prs: [pr], cap: 2, codex: 'L3', claude: false, gemini: false, grok: true, outcome: () => ({ kind: 'result', verdict: 'PASS' }) });
  await g.tick(0); await g.tick(5);
  const n = world({ ...ctx, universeRoot: join(ctx.universeRoot, 'over') }, { prs: [pr], cap: 2, codex: 'L3', claude: false, gemini: false, grok: false, outcome: () => ({ kind: 'result', verdict: 'PASS' }) });
  const n1 = await n.tick(0); const n2 = await n.tick(5);
  const obs = {
    grok: { picks: g.spawned.map(x => x.reviewer), settled: Object.values(g.state().settled).map(v => v.disposition), glm: glmPicks(g.spawned) },
    none: { spawned: n.spawned.length, mails: n.mails.map(m => `${m.to}:${m.kind}:${m.body.includes('판정국 델타 waiver')}:${m.body.includes('GLM 대체 없음')}`), kpi: [n1.kpi, n2.kpi],
      acted: [acted(n1), acted(n2)] },
    reviewTab: reviewTabMail([...g.mails, ...n.mails]),
  };
  ctx.recorder.event('sup:review-both-blocked', obs);
  const want = {
    grok: { picks: ['grok'], settled: ['clear'], glm: 0 },
    none: { spawned: 0, mails: ['OP:request:true:true'], kpi: [1, 1], acted: [[`waiver-card:${pr}@${headOf(pr).slice(0, 12)}`], []] },
    reviewTab: 0,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('both-blocked', obs);
  return { ok: true };
}

async function noResultScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const pr = 44001 + ctx.seed * 2; // odd → gemini-acp
  const w = world(ctx, { prs: [pr], cap: 2, codex: 'L0', claude: true, grok: true, outcome: () => ({ kind: 'stall' }) });
  const marks: string[] = [];
  for (const m of [0, 10, 16, 21, 31, 37, 42]) { const r = await w.tick(m); marks.push(`${m}:${acted(r).map(a => a.split(':')[0]).join(',') || '-'}`); }
  const s = w.state(); const k = `${pr}@${headOf(pr).slice(0, 12)}`;
  const obs = { marks, stopped: w.stopped.length, retries: s.retries[k] ?? 0, incidents: s.incidents, spawned: w.spawned.length, held: w.held.size };
  ctx.recorder.event('sup:review-no-result', obs);
  const want = { marks: ['0:review', '10:-', '16:settle', '21:review', '31:-', '37:settle', '42:-'], stopped: 2, retries: 2, incidents: [k], spawned: 2, held: 0 };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('no-result-retry', obs);
  return { ok: true };
}

async function adoptStaleScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const a = 45001 + ctx.seed * 2; const b = a + 1; // odd → gemini-acp · even → claude-acp
  const w = world(ctx, { prs: [a, b], cap: 2, codex: 'L0', claude: true, grok: true, outcome: () => ({ kind: 'result', verdict: 'PASS' }) });
  const oldHead = `${b.toString(16).padStart(8, '0')}${'cd'.repeat(16)}`;
  const policy = loadReviewMixPolicy(); const gm = reviewerModel('gemini-acp', policy); const cm = reviewerModel('claude-acp', policy);
  // results that no run of this loop owns: #a on its current head (FAIL · no security finding) · #b only on its OLD head
  writeFileSync(join(w.results, `pr-${a}-${headOf(a).slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: 'FAIL', headCommit: headOf(a), reviewer: 'gemini-acp', model: gm, respondedModel: gm, mustFix: ['변수 이름'], shouldFix: [] }));
  writeFileSync(join(w.results, `pr-${b}-${oldHead.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: 'FAIL', headCommit: oldHead, reviewer: 'claude-acp', model: cm, respondedModel: `claude-${cm}`, mustFix: ['x'], shouldFix: [] }));
  const r1 = await w.tick(0); const r2 = await w.tick(5); const r3 = await w.tick(10);
  const s = w.state(); const k = (pr: number) => `${pr}@${headOf(pr).slice(0, 12)}`;
  const land = (pr: number, head: string) => { const t = readTerraReview(w.results, pr, head); return t ? `${t.verdict.toLowerCase()}:${t.securityFindings.length}` : 'none'; };
  const obs = {
    acted: [acted(r1), acted(r2), acted(r3)].map(x => x.sort()),
    spawned: w.spawned.map(x => `${x.pr - a}:${x.reviewer}`),
    settled: [a, b].map(pr => `${s.settled[k(pr)]?.verdict ?? '-'}:${s.settled[k(pr)]?.disposition ?? '-'}:${s.settled[k(pr)]?.reviewer ?? '-'}`),
    land: [land(a, headOf(a)), land(b, headOf(b)), land(b, oldHead)],
    kpi: [r1.kpi, r2.kpi, r3.kpi], held: w.held.size, glm: glmPicks(w.spawned), mails: w.mails.length,
  };
  ctx.recorder.event('sup:review-adopt-stale', obs);
  const want = {
    acted: [[`review:${k(b)}`, `settle:${k(a)}`], [`settle:${k(b)}`], []],
    spawned: ['1:claude-acp'],
    settled: ['FAIL:clear:gemini-acp', 'PASS:clear:claude-acp'],
    land: ['warn:0', 'pass:0', 'fail:0'],
    kpi: [0, 0, 0], held: 0, glm: 0, mails: 0,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('adopt-stale', obs);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SUP-REVIEW-MIX-CAP', title: 'review-loop (review-loop.observe): review-required 4 · cap 2 → 2 at once · reviewer by PR number (Claude ACP : Gemini ACP) · FAIL without security → clear (rejected with reason · land graph reads warn) · security → author card · REVIEW-1 mail 0 · GLM 0', run: mixCapScene },
  { id: 'SUP-REVIEW-OVERLOAD', title: 'review-loop: Claude ACP overloads twice on the same PR → the third run goes to Gemini ACP (agy)', run: overloadScene },
  { id: 'SUP-REVIEW-BOTH-BLOCKED', title: 'review-loop: no Claude account ⊕ agy limit ⊕ codex L3 → grok under cap · grok over cap → one 판정국 delta-waiver card to OP (L0 · JUD 탭 은퇴 12-01) · GLM 0', run: bothBlockedScene },
  { id: 'SUP-REVIEW-NO-RESULT', title: 'review-loop: no result for no_result_min → stop (exact pid) ⊕ retry once → again → incident', run: noResultScene },
  { id: 'SUP-REVIEW-ADOPT-STALE', title: 'review-loop: a same-head result no run owns (another host) → settled once (triage → land reads warn) · no review for it · an OLD-head result never applied to the new head', run: adoptStaleScene },
];
