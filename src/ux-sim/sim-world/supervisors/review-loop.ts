// SIM-WORLD supervisors · JUD-LOOP-REVIEW — the loop agent review-loop (an agent.yaml instance of the shared kind review-loop.observe)
// on the REAL path: supervisorTick over graphs/loop-agents/review-loop/agent.yaml (policies · KPI · rights) ⊕ the REAL review mix
// (graphs/policies/review-mix.yaml · kit/review-mix decideReviewer with synthetic signals) ⊕ the REAL reviewer flags
// (reviewerModel · selfReviewArgsFor) ⊕ the REAL triage file writer and the REAL land graph reader (readTerraReview). Fakes: the land
// ledger rows, the slot ledger (cap N), the review child (finishes as each scene says) and the mail door. Synthetic PR numbers only
// (seed-shifted) · literal expectations (OPS-RULES 11) · LLM 0 · no network · no GitHub.
//   SUP-REVIEW-MIX-CAP:      review-required 4 · cap 2 → 2 at once · reviewer by weighted PR slot · a FAIL
//                            with no security finding → clear (2 rejected with reason · triage file → the land graph retains fail:0) · a
//                            security finding → author card (land graph refuses) · then the next 2 · REVIEW-1 tab mail 0 · GLM 0
//   SUP-REVIEW-OVERLOAD:     Claude ACP overloads twice on the same PR → the third run goes to Gemini ACP (picks claude-acp · claude-acp ·
//                            gemini-acp · its flags --acp --acp-backend agy)
//   SUP-REVIEW-BOTH-BLOCKED: no Claude account ⊕ agy at its limit ⊕ codex L3 → agy-claude · failure streak → one 판정국 delta-waiver card to
//                            OP (the L0 since the JUD tabs retired 12-01 · one per head · no review) · GLM 0
//   SUP-REVIEW-NO-RESULT:    a review with no result for no_result_min → stopped (exact pid) and run again · under-budget stalls incur
//                            no retry charge or incident (#43764: stalls carry no evidence about the diff)
//   SUP-REVIEW-ADOPT-STALE:  (REVIEW-LOOP-CLEAR-STALE) a same-head FAIL result no run of this loop owns (another host's capsule) →
//                            settled on the first tick (triage file → the land graph retains fail:0) · no review spawned for it · once only ·
//                            a PR whose only result is for its OLD head → reviewed on the new head, the old result never applied
//   SUP-REVIEW-HOL-ROUND-CAP: (REVIEW-LOOP-HOL-ROUND-CAP · 12-10 03:3x live: #43890 · #44096 · #44292 re-dispatched every tick all night ·
//                            0 reviews ran) 3 heads the door refuses `waiver-needed` (r5 cap) at the head of the queue + 10 plain waits ·
//                            cap 4 → after the one refusal each the 10 fill every slot · each capped head gets ONE owner route
//                            (LAND-REPAIR cell) · never dispatched again · a new PR-own diff on one of them → reviewed again
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, TickReport } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createReviewLoopBody, readReviewResultView, writeTriageFile, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { readReviewLoopState } from '../../../kit/review-loop/index.js';
import { decideReviewer, parseReviewMixPolicy, reviewerModel, type CodexLevel, type Reviewer } from '../../../kit/review-mix/index.js';
import { composeReviewMix, loadLlmPack } from '../../../kit/resource-facts/llm-pack.js';
import { selfReviewArgsFor } from '../../../llm-route/route-cli.js';
import { readTerraReview } from '../../../cli/land-graph-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

// The synthetic world has no Codex subscription, regardless of the host running SimKit.
function scenePolicy() {
  const { raw, errors } = loadLlmPack();
  if (!raw) throw new Error(errors.join(' · '));
  return parseReviewMixPolicy(composeReviewMix(raw, 'no-subscription'));
}

const ID = 'review-loop';
const T0 = Date.parse('2027-01-04T01:00:00Z');
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const headOf = (pr: number) => `${pr.toString(16).padStart(8, '0')}${'ab'.repeat(16)}`; // 40 hex
const SEC_PATH = 'src/auth/session.ts';

type Outcome = { kind: 'result'; verdict: string; mustFix?: string[]; shouldFix?: string[]; security?: string[] } | { kind: 'overload' } | { kind: 'log'; text: string } | { kind: 'stall' } | { kind: 'cap' };
interface Mail { key: string; to: string; body: string; kind: string }

export function world(ctx: Pick<SimWorldScenarioContext, 'universeRoot'>, o: { prs: number[]; cap: number; codex: CodexLevel; claude: boolean; grok: boolean; gemini?: boolean; failing?: Reviewer; outcome: (pr: number, reviewer: Reviewer, attempt: number) => Outcome; trainRequests?: ReviewLoopDeps['trainRequests'] }) {
  const stateRoot = join(ctx.universeRoot, 'state'); mkdirSync(stateRoot, { recursive: true });
  const results = join(ctx.universeRoot, 'review-results'); mkdirSync(results, { recursive: true });
  let clock = T0;
  const policy = scenePolicy();
  const heads = new Map<number, string>(o.prs.map(pr => [pr, headOf(pr)]));
  const repairs: { pr: number; head: string }[] = [];
  const rows = o.prs.map(pr => ({ at: new Date(T0 - (100 - (pr % 50)) * MIN).toISOString(), pr, head: headOf(pr), event: 'decision', action: 'wait', cls: 'review-required', why: `security-4 auth:${SEC_PATH} · terra none` }));
  const held = new Map<string, number>(); // slot token → pid
  const alive = new Set<number>(); const logs = new Map<number, string>(); const pidRun = new Map<number, { pr: number; reviewer: Reviewer; attempt: number; at: number }>();
  const spawned: { pr: number; reviewer: Reviewer; args: string[] }[] = []; const stopped: number[] = []; const mails: Mail[] = []; const keys = new Set<string>();
  const attempts = new Map<number, number>();
  let pid = 5000, peakHeld = 0;
  const finish = () => { // a child whose time came: write its result / log, then exit
    for (const [p, r] of pidRun) {
      if (!alive.has(p) || clock - r.at < 3 * MIN) continue;
      const out = o.outcome(r.pr, r.reviewer, r.attempt);
      if (out.kind === 'stall') continue;
      alive.delete(p);
      if (out.kind === 'overload') { logs.set(p, `review failed: 529 overloaded_error (${r.reviewer})`); continue; }
      if (out.kind === 'log') { logs.set(p, out.text); continue; }
      // the review door's own r5-cap refusal line (self review --json · no result file)
      if (out.kind === 'cap') { const h = heads.get(r.pr)!; logs.set(p, JSON.stringify({ pr: String(r.pr), reviewed: false, refusal: 'waiver-needed', failureReason: 'waiver-needed', loopBreaker: { state: 'waiver-needed', reason: 'review-cap-exceeded', incidentId: `review-cap:pr-${r.pr}:head-${h}` }, previousRoundCount: 5, headCommit: h })); continue; }
      const head = heads.get(r.pr)!;
      writeFileSync(join(results, `pr-${r.pr}-${head.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: out.verdict, headCommit: head,
        // an ACP reviewer's saved result carries the responder's own model id (claude-…), not the ACP tier alias
        model: reviewerModel(r.reviewer, policy), respondedModel: r.reviewer === 'claude-acp' ? `claude-${reviewerModel(r.reviewer, policy)}` : reviewerModel(r.reviewer, policy), reviewer: r.reviewer, mustFix: out.mustFix ?? [], shouldFix: out.shouldFix ?? [],
        securityFindings: (out.security ?? []).map(text => ({ securityClass: 'secrets', text })) }));
    }
  };
  const deps: ReviewLoopDeps = {
    landRows: () => rows,
    ...(o.trainRequests ? { trainRequests: o.trainRequests } : {}),
    decide: pr => decideReviewer({ pr, policy, signals: { codexLevel: o.codex, grokUsable: o.grok, weeklyUsableAt: () => o.grok,
      failing: o.failing ? { [o.failing]: 'simulated failure streak' } : {},
      geminiBlocked: o.gemini === false ? 'agy usage limit until 2026-11-30T05:00:00.000Z' : null,
      claude: o.claude ? { account: 'sim-a', home: '/sim/claude-a', looked: [], unmeasured: false } : { account: null, home: null, looked: [{ account: 'sim-a', resetAt: null, resetFrom: 'none', verdict: 'seven_day 99% ≥ 95% — skipped' }], unmeasured: false } } }),
    freeSlots: () => Math.max(0, o.cap - held.size),
    result: (pr, head) => readReviewResultView(results, pr, head),
    alive: p => alive.has(p),
    logTail: path => logs.get(Number(path.split(':')[1])) ?? '',
    start(pr, _head, reviewer) {
      if (held.size >= o.cap) return { ok: false, why: 'slot cap-full' };
      const args = selfReviewArgsFor({ engine: policy.reviewers[reviewer].engine, model: reviewerModel(reviewer, policy) } as Parameters<typeof selfReviewArgsFor>[0]);
      const p = ++pid; const token = `t${p}`; held.set(token, p); peakHeld = Math.max(peakHeld, held.size); alive.add(p);
      const n = (attempts.get(pr) ?? 0) + 1; attempts.set(pr, n);
      pidRun.set(p, { pr, reviewer, attempt: n, at: clock }); spawned.push({ pr, reviewer, args });
      return { ok: true, token, pid: p };
    },
    release: token => { if (token) held.delete(token); },
    heartbeat: () => {},
    stop: p => { stopped.push(p); alive.delete(p); return true; },
    writeTriage: (pr, head, row) => writeTriageFile(results, pr, head, row, `loop:${ID}`),
    post: (key, to, body, kind) => { if (keys.has(key)) return null; keys.add(key); mails.push({ key, to, body, kind }); return mails.length; },
    repairCapped: (pr, head) => { const had = repairs.some(x => x.pr === pr); repairs.push({ pr, head }); return had ? 'exists' : 'added'; },
  };
  /** A new PR-own diff on `pr` (the land graph's next decision names the new head). */
  const push = (pr: number, head: string) => { heads.set(pr, head); rows.push({ ...rows.find(r => r.pr === pr)!, at: new Date(clock).toISOString(), head }); };
  const card = loadCard(ID);
  const home = agentHome(stateRoot, ID);
  // the run's log path carries the pid for the fake log reader (the live door reads the file)
  const loop = createReviewLoopBody({ stateRoot, card }, deps);
  const incidents: { key: string; owner: string }[] = [];
  const body: typeof loop = { ...loop, async observe(context) {
    const observation = await loop.observe(context);
    for (const { key, owner } of observation.incidents ?? []) incidents.push({ key, owner });
    return observation;
  } };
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
  return { tick, incidents, spawned, stopped, mails, results, stateRoot, state: () => readReviewLoopState(home), held, repairs, push, get peakHeld() { return peakHeld; } };
}

const glmPicks = (spawned: readonly { reviewer: string; args: string[] }[]) => spawned.filter(s => /glm|z-?ai|zhipu/iu.test(`${s.reviewer} ${s.args.join(' ')}`)).length;
const reviewTabMail = (mails: readonly Mail[]) => mails.filter(m => /^REVIEW-\d/u.test(m.to)).length;
const acted = (r: TickReport) => r.acted.map(a => a.split(':').slice(0, 2).join(':'));

async function mixCapScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const base = 41010 + ctx.seed * 100; // Keep the same four slots across seeds in the spread mix.
  const prs = [base + 1, base + 2, base + 3, base + 4];
  const w = world(ctx, { prs, cap: 2, codex: 'L0', claude: true, grok: true, outcome: pr =>
    pr === base + 1 ? { kind: 'result', verdict: 'FAIL', mustFix: ['테스트 이름이 모호함', '로그 문구 다듬기'], shouldFix: ['주석 추가'] }
      : pr === base + 2 ? { kind: 'result', verdict: 'FAIL', security: ['토큰이 로그에 남음'], mustFix: ['토큰 마스킹'] }
        : { kind: 'result', verdict: 'PASS' } });
  const r1 = await w.tick(0);   // 2 reviews (cap 2) — the two oldest waits
  const r2 = await w.tick(5);   // settle both · only slots free at tick entry can start (#46369)
  const r3 = await w.tick(10);  // start the next two
  const r4 = await w.tick(15);  // settle the last two
  const s = w.state();
  const k = (pr: number) => `${pr}@${headOf(pr).slice(0, 12)}`;
  const obs = {
    acted: [acted(r1), acted(r2), acted(r3), acted(r4)].map(a => a.sort()),
    spawned: w.spawned.map(x => `${x.pr - base}:${x.reviewer}`),
    concurrentMax: w.peakHeld, held: w.held.size,
    disposition: prs.map(pr => s.settled[k(pr)]?.disposition ?? null),
    rejected: s.settled[k(base + 1)]?.rejected.map(r => r.why.startsWith('CEO 11-29 17:0x 과한 지적 리젝')) ?? null,
    edge: s.settled[k(base + 1)]?.edge.length ?? null,
    must: s.settled[k(base + 2)]?.must.length ?? null,
    land: prs.map(pr => { const t = readTerraReview(w.results, pr, headOf(pr)); return t ? `${t.verdict.toLowerCase()}:${t.securityFindings.length}` : 'none'; }),
    kpi: [r1.kpi, r2.kpi, r3.kpi, r4.kpi], glm: glmPicks(w.spawned), reviewTab: reviewTabMail(w.mails), mails: w.mails.length,
  };
  ctx.recorder.event('sup:review-mix-cap', obs);
  const want = {
    acted: [['review:' + k(base + 1), 'review:' + k(base + 2)].sort(), ['settle:' + k(base + 1), 'settle:' + k(base + 2)].sort(),
      ['review:' + k(base + 3), 'review:' + k(base + 4)].sort(), ['settle:' + k(base + 3), 'settle:' + k(base + 4)].sort()],
    spawned: ['1:claude-acp', '2:gemini-acp', '3:agy-claude', '4:claude-acp'],
    concurrentMax: 2, held: 0,
    disposition: ['clear', 'author-card', 'clear', 'clear'], rejected: [true, true], edge: 1, must: 1,
    // #41507 e54be211 (AUTOPSY-LAND-REVIEW-DISPOSITION): a loop:* triage never clears a FAIL that still carries functional mustFix —
    // the land reader keeps fail:0 (the land gate admits it as security-only via REVIEW-FAIL-SECURITY-ONLY · was warn:0)
    land: ['fail:0', 'fail:1', 'pass:0', 'pass:0'],
    kpi: [2, 2, 0, 0], glm: 0, reviewTab: 0, mails: 0,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('mix-cap', obs);
  return { ok: true };
}

async function overloadScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const pr = 42001 + ctx.seed * 100; // The spread mix needs a Claude primary for both overload attempts.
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
  // Grok left the mix (#47894). The remaining agy-claude lane must also fail before waiver.
  const g = world(ctx, { prs: [pr], cap: 2, codex: 'L3', claude: false, gemini: false, grok: true, outcome: () => ({ kind: 'result', verdict: 'PASS' }) });
  await g.tick(0); await g.tick(5);
  const n = world({ ...ctx, universeRoot: join(ctx.universeRoot, 'over') }, { prs: [pr], cap: 2, codex: 'L3', claude: false, gemini: false, grok: false, failing: 'agy-claude', outcome: () => ({ kind: 'result', verdict: 'PASS' }) });
  const n1 = await n.tick(0); const n2 = await n.tick(5);
  const obs = {
    remaining: { picks: g.spawned.map(x => x.reviewer), settled: Object.values(g.state().settled).map(v => v.disposition), glm: glmPicks(g.spawned) },
    none: { spawned: n.spawned.length, mails: n.mails.map(m => `${m.to}:${m.kind}:${m.body.includes('판정국 델타 waiver')}:${m.body.includes('GLM 대체 없음')}`), kpi: [n1.kpi, n2.kpi],
      acted: [acted(n1), acted(n2)] },
    reviewTab: reviewTabMail([...g.mails, ...n.mails]),
  };
  ctx.recorder.event('sup:review-both-blocked', obs);
  const want = {
    remaining: { picks: ['agy-claude'], settled: ['clear'], glm: 0 },
    none: { spawned: 0, mails: [], kpi: [1, 1], acted: [[], []] },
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
  // #43764 81eaa444 (review retries scoped to PR content failures): a stall carries no evidence about the diff — stopped (exact pid)
  // and run again without a retry charge while below the stall budget.
  const want = { marks: ['0:review', '10:-', '16:settle', '21:review', '31:-', '37:settle', '42:review'], stopped: 2, retries: 0, incidents: [] as string[], spawned: 3, held: 1 };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('no-result-retry', obs);
  return { ok: true };
}

async function adoptStaleScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const a = 45003 + ctx.seed * 100; const b = a + 1; // Keep the refreshed head on a Claude slot under the spread mix.
  const w = world(ctx, { prs: [a, b], cap: 2, codex: 'L0', claude: true, grok: true, outcome: () => ({ kind: 'result', verdict: 'PASS' }) });
  const oldHead = `${b.toString(16).padStart(8, '0')}${'cd'.repeat(16)}`;
  const policy = scenePolicy(); const gm = reviewerModel('gemini-acp', policy); const cm = reviewerModel('claude-acp', policy);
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
    land: ['fail:0', 'pass:0', 'fail:0'], // #41507 e54be211: FAIL + functional mustFix stays fail:0 under a loop:* triage (was warn:0)
    kpi: [0, 0, 0], held: 0, glm: 0, mails: 0,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('adopt-stale', obs);
  return { ok: true };
}

async function holRoundCapScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const base = 46000 + ctx.seed * 50; // a multiple of 50 → the land rows' age order = PR order (the capped three are the oldest)
  const capped = [base + 1, base + 2, base + 3];
  const plain = Array.from({ length: 10 }, (_, i) => base + 4 + i);
  const newHead = `${(base + 1).toString(16).padStart(8, '0')}${'ef'.repeat(16)}`;
  const w = world(ctx, { prs: [...capped, ...plain], cap: 4, codex: 'L0', claude: true, grok: true,
    outcome: (pr, _reviewer, attempt) => (capped.includes(pr) && !(pr === base + 1 && attempt > 1) ? { kind: 'cap' } : { kind: 'result', verdict: 'PASS' }) });
  const spawnsAt: string[] = [];
  const tickAt = async (m: number) => { const before = w.spawned.length; const r = await w.tick(m);
    spawnsAt.push(`${m}:${w.spawned.slice(before).map(x => x.pr - base).join(',') || '-'}`); return r; };
  for (const m of [0, 5, 10, 15, 20, 25, 30, 35]) await tickAt(m);
  const s = w.state(); const k = (pr: number, head = headOf(pr)) => `${pr}@${head.slice(0, 12)}`;
  const before = {
    spawnsAt: [...spawnsAt],
    cappedSpawns: capped.map(pr => w.spawned.filter(x => x.pr === pr).length),
    plainSettled: plain.filter(pr => s.settled[k(pr)]?.verdict === 'PASS').length,
    repairs: w.repairs.map(x => x.pr - base),
    capHeld: Object.keys(s.capHeld ?? {}).sort(),
    retries: capped.map(pr => s.retries[k(pr)] ?? 0),
    held: w.held.size, glm: glmPicks(w.spawned), opMail: w.mails.length,
  };
  // a new PR-own diff on the first capped PR → a new key → reviewed again (the other two stay skipped · no second route)
  w.push(base + 1, newHead);
  await tickAt(40); await tickAt(45);
  const s2 = w.state();
  const after = { spawnsAt: spawnsAt.slice(before.spawnsAt.length), settled: s2.settled[k(base + 1, newHead)]?.verdict ?? null, repairs: w.repairs.length, held: w.held.size };
  const obs = { before, after };
  ctx.recorder.event('sup:review-hol-round-cap', obs);
  const want = {
    before: {
      // A full batch settles before its slots become available on the next tick (#46369).
      spawnsAt: ['0:1,2,3,4', '5:-', '10:5,6,7,8', '15:-', '20:9,10,11,12', '25:-', '30:13', '35:-'],
      cappedSpawns: [1, 1, 1], plainSettled: 10, repairs: [1, 2, 3],
      capHeld: capped.map(pr => k(pr)).sort(), retries: [0, 0, 0], held: 0, glm: 0, opMail: 0,
    },
    after: { spawnsAt: ['40:1', '45:-'], settled: 'PASS', repairs: 3, held: 0 },
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) return fail('hol-round-cap', obs);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SUP-REVIEW-MIX-CAP', title: 'review-loop (review-loop.observe): review-required 4 · cap 2 → 2 at once · reviewer by weighted PR slot · FAIL without security → clear (rejected with reason · land graph retains fail:0) · security → author card · REVIEW-1 mail 0 · GLM 0', run: mixCapScene },
  { id: 'SUP-REVIEW-OVERLOAD', title: 'review-loop: Claude ACP overloads twice on the same PR → the third run goes to Gemini ACP (agy)', run: overloadScene },
  { id: 'SUP-REVIEW-BOTH-BLOCKED', title: 'review-loop: no Claude account ⊕ agy limit ⊕ codex L3 → agy-claude · failure streak → one 판정국 delta-waiver card to OP (L0 · JUD 탭 은퇴 12-01) · GLM 0', run: bothBlockedScene },
  { id: 'SUP-REVIEW-NO-RESULT', title: 'review-loop: no result for no_result_min → stop (exact pid) ⊕ run again · a stall is never charged (no retry count · no incident · #43764)', run: noResultScene },
  { id: 'SUP-REVIEW-HOL-ROUND-CAP', title: 'review-loop: 3 r5-capped heads at the queue head + 10 plain → the 10 fill the slots · one LAND-REPAIR route per capped head · never re-dispatched · a new PR-own diff → reviewed again', run: holRoundCapScene },
  { id: 'SUP-REVIEW-ADOPT-STALE', title: 'review-loop: a same-head result no run owns (another host) → settled once (triage → land retains fail:0) · no review for it · an OLD-head result never applied to the new head', run: adoptStaleScene },
];
