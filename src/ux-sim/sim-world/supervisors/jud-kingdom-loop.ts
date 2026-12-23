// SIM-WORLD supervisors — JUD-KINGDOM-LOOP-TAKEOVER (대표 12-01 07:1x «JUD 탭 0 · 판정국 루프 에이전트 전환 12-02 까지»).
// The JUD tabs' last own work — security-4 judgment with its veto, independent of the author — run by the two loops alone:
// the judge butler (REAL wakeButler → runTick → judgeCell → kit/judge-standards) splits the security-4 cells off as «보안 판정 몫»
// into the ONE review ledger (REAL stage-ledger/review · file store under the scene root) · the review loop (REAL agent.yaml card ⊕
// supervisorTick ⊕ createReviewLoopBody) picks them up with a reviewer of another model family than the author's (REAL review-mix.yaml
// independence ⊕ decideReviewer) and records the result in the same ledger · the butler reads it back (REAL readLandReviewLive) →
// a real security defect = a «보안 HOLD» under the judge-standards veto row (REAL hold ledger) ⊕ ONE OP card · a clean review = signed.
// Fakes: the PR facts (gh pr view · receipts), the review child (finishes one tick later as the scene says), the mail store (key-idempotent)
// and the slot cap. Five seeds per scene, legacy and graph engines. Literal expectations (rule 11) · LLM 0 · no network · no GitHub.
//   JK-SEC-LOOP  cells 7 = 5 ordinary + 2 security-4 → tick 1: the 5 signed · the 2 requested in the review ledger (scope security-4 ·
//                via judge · no author mail) · review loop: the claude-authored PR (primary claude-acp) → claude-acp (no claude signal · REVIEW-INDEP-NO-CLAUDE 12-03) · the agy-authored PR
//                (primary gemini-acp) → claude-acp (independence) · both runs carry scope security-4 · results: one real secret-leak finding,
//                one PASS → tick 2: one «보안 HOLD» (policy row · by JUDGE-BUTLER) ⊕ ONE OP card · the clean one signed · judge-tab mail 0.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { addHold, liftHold, readHolds } from '../../../hold-ledger/hold-ledger.js';
import { VETO_POLICY_ROW, type ButlerPorts } from '../../../judge-butler/body.js';
import { runJudKingdomDay } from '../../../kit/jud-kingdom-day/index.js';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import { judgeRequestWaits, readReviewLoopState, type ReviewResultView } from '../../../kit/review-loop/index.js';
import { authorFamilies, decideReviewer, loadReviewMixPolicy, type Reviewer } from '../../../kit/review-mix/index.js';
import { projectReviewLedger, requestReview } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo, readLandReviewLive } from '../../../kit/stage-ledger/review-live.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { fail, head, NOW, same, wake, yellow } from './judge-binding.js';
import { declared } from './judge-sim-receipt.js';

const SEC_FILE = 'src/shell-runner/dispatch.ts'; // remote-exec (graphs/policies/security4-paths.yaml)
const FINDING = 'secret-leak:token printed in the dispatch log (src/shell-runner/dispatch.ts:42 · run → log line)';
const MIN = 60_000; // not-policy: one minute in ms (scene clock unit)
interface Mail { readonly key: string; readonly to: string; readonly body: string }
const judgeTabMail = (mails: readonly Mail[]): Mail[] => mails.filter(m => /^(JUD(-[A-Z0-9]+)?|REVIEW-\d+)$/u.test(m.to.toUpperCase()));

async function scene(ctx: SimWorldScenarioContext, tag: string, body: (seed: number, engine: SimWorldEngine) => Promise<SimWorldScenarioOutcome | null>): Promise<SimWorldScenarioOutcome> {
  for (const seed of [0, 1, 2, 3, 4].map(i => ctx.seed + i)) { const out = await body(seed, ctx.engine); if (out) return out; }
  ctx.recorder.event('jud-kingdom-loop:scene', { scenario: ctx.scenarioId, engine: ctx.engine, seeds: 5, tag });
  return { ok: true };
}

async function secLoop(seed: number, engine: SimWorldEngine, ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const base = 46000 + seed * 10; // even base: S1 = base+6 (even → primary claude-acp) · S2 = base+7 (odd → primary gemini-acp)
  const stem = `JKL${seed}`;
  const ordinary = [0, 1, 2, 3, 4].map(i => ({ id: `${stem}-N${i + 1}`, pr: base + i }));
  const S1 = { id: `${stem}-SEC-CC`, pr: base + 6 }; const S2 = { id: `${stem}-SEC-AGY`, pr: base + 7 };
  const root = join(ctx.universeRoot, `jk-${engine}-s${seed}`);
  const stateRoot = join(root, 'state'); const holdRoot = join(root, 'holds');
  mkdirSync(stateRoot, { recursive: true }); mkdirSync(holdRoot, { recursive: true });
  const io = liveReviewIo(stateRoot);
  if (!io) return fail('review-ledger-policy', 'graphs/policies/stage-ledger/review.yaml unreadable');

  // ── the judge butler (real body) ──
  const mails: Mail[] = [];
  const post: ButlerPorts['post'] = (key, to, body) => { if (mails.some(m => m.key === key)) return null; mails.push({ key, to, body }); return 900 + mails.length; };
  const ports: Partial<ButlerPorts> = {
    post,
    holdVeto: input => addHold(holdRoot, { ...input, by: 'JUDGE-BUTLER' }, { now: NOW, fact: null }).id,
    liftPolicyHold: (id, reason) => { liftHold(holdRoot, id, { by: 'JUDGE-BUTLER', reason }, { now: NOW, fact: null, coordinatorsOf: () => [] }); },
    requestSecurityReview: ({ pr, head: h, cell, scope }) => { const r = requestReview(io, { pr, head: h, actor: 'JUDGE-BUTLER', via: 'judge', reason: `judge-butler ${scope} ${cell}`, scope, cell }, NOW); return r.ok ? r.id : null; },
  };
  const cells = [...ordinary.map(c => yellow(c.id, `#${c.pr}`)), yellow(S1.id, `#${S1.pr}`), yellow(S2.id, `#${S2.pr}`)];
  const prs = [...ordinary.map(c => declared(c.pr, c.id)), declared(S1.pr, S1.id), declared(S2.pr, S2.id)];
  const secPrs = new Set([S1.pr, S2.pr]);
  const review = (pr: number) => readLandReviewLive(stateRoot, pr, head(pr));
  const tick = (view = cells) => wake(ctx, `jk-butler-${engine}-s${seed}`, engine, view, prs, [], undefined, undefined,
    { ports, holds: readHolds(holdRoot, NOW), files: pr => (secPrs.has(pr) ? [SEC_FILE] : [`src/sim-${pr}.ts`]),
      security: pr => [...(review(pr)?.securityFindings ?? [])], terra: pr => { const r = review(pr); return r ? { verdict: r.verdict } : null; } });

  const t1 = await tick();
  const want1 = ordinary.map(c => c.id).sort();
  if (!same(t1.signed, want1)) return fail('t1-signed', `seed ${seed} ${engine}: ${JSON.stringify(t1)}`);
  const read1 = io.store.read();
  const asked = read1.ok ? projectReviewLedger(read1.rows).list.filter(e => e.scope === 'security-4').map(e => `${e.pr}:${e.state}:${e.via}:${e.cell}:${e.requestedBy}`) : ['unreadable'];
  const wantAsked = [`${S1.pr}:requested:judge:${S1.id}:JUDGE-BUTLER`, `${S2.pr}:requested:judge:${S2.id}:JUDGE-BUTLER`];
  if (!same(asked, wantAsked)) return fail('t1-ledger', `seed ${seed} ${engine}: ${JSON.stringify(asked)}`);
  if (mails.some(m => m.key.startsWith('security:'))) return fail('t1-author-mail', `seed ${seed} ${engine}: ${JSON.stringify(mails)}`);

  // ── the review loop (real card ⊕ body ⊕ supervisorTick) ──
  const policy = loadReviewMixPolicy();
  const authorSrc: Record<number, { branch: string; commits: string }> = {
    [S1.pr]: { branch: `hand-7/sec-${seed}`, commits: 'fix(shell): dispatch\n\nCo-Authored-By: Claude Opus <noreply@anthropic.com>' },
    [S2.pr]: { branch: `hand-agy-1/sec-${seed}`, commits: 'feat(shell): dispatch log — reviewed by gemini-acp later' },
  };
  const outcome: Record<number, ReviewResultView> = {
    [S1.pr]: { verdict: 'FAIL', reviewer: '', security: [FINDING], mustFix: [FINDING], shouldFix: [] },
    [S2.pr]: { verdict: 'PASS', reviewer: '', security: [], mustFix: [], shouldFix: [] },
  };
  let clock = NOW.getTime();
  const started: { pr: number; reviewer: Reviewer; scope: string | null; author: string; at: number }[] = [];
  const loopMails: Mail[] = [];
  const deps: ReviewLoopDeps = {
    landRows: () => [],
    judgeRequests: () => { const r = io.store.read(); return r.ok ? judgeRequestWaits(projectReviewLedger(r.rows)) : []; },
    authorFamilies: pr => authorFamilies(authorSrc[pr] ?? { branch: '', commits: '' }, policy),
    decide: (pr, fams) => decideReviewer({ pr, policy, ...(fams !== undefined ? { authorFamilies: fams } : {}), signals: { codexLevel: 'L0', grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null,
      claude: { account: 'sim-a', home: '/sim/claude-a', looked: [], unmeasured: false } } }),
    freeSlots: () => 2 - started.filter(s => clock - s.at < 3 * MIN).length,
    result: (pr) => { const s = started.find(x => x.pr === pr); return s && clock - s.at >= 3 * MIN ? { ...outcome[pr]!, reviewer: s.reviewer } : null; },
    alive: pid => { const s = started[pid - 7001]; return !!s && clock - s.at < 3 * MIN; },
    logTail: () => '',
    start(pr, _head, reviewer, _log, opts) {
      started.push({ pr, reviewer, scope: opts?.scope ?? null, author: (opts?.authorFamilies ?? []).join('+') || 'unknown', at: clock });
      return { ok: true, token: `t${pr}`, pid: 7000 + started.length };
    },
    release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true,
    post: (key, to, body) => { if (loopMails.some(m => m.key === key)) return null; loopMails.push({ key, to, body }); return loopMails.length; },
  };
  const card = loadCard('review-loop');
  const body = createReviewLoopBody({ stateRoot, card }, deps);
  const lports: AgentPorts = { memory: fileAgentMemory(stateRoot, 'review-loop', card.supervisor), post: (k, to, b, kind) => deps.post(k, to, b, kind ?? 'info') as number | null, beat: () => {} };
  await supervisorTick(card, body, lports, new Date(clock));
  const picks = started.map(s => `${s.pr}:${s.reviewer}:${s.scope}:${s.author}`).sort();
  const byPr = new Map(started.map(s => [s.pr, s]));
  const s1Pick = byPr.get(S1.pr);
  const s2Pick = byPr.get(S2.pr);
  if (
    started.length !== 2 || !s1Pick || !s2Pick
    || s1Pick.scope !== 'security-4' || s1Pick.author !== 'unknown' || !policy.independence?.reviewerFamily[s1Pick.reviewer]
    || s2Pick.scope !== 'security-4' || s2Pick.author !== 'gemini'
    || !policy.independence?.reviewerFamily[s2Pick.reviewer] || policy.independence?.reviewerFamily[s2Pick.reviewer] === 'gemini'
  ) {
    return fail('independence', `seed ${seed} ${engine}: ${JSON.stringify(picks)}`);
  }
  clock += 5 * MIN;
  await supervisorTick(card, body, lports, new Date(clock)); // the children finished → settle → results in the ONE review ledger
  const settled = Object.values(readReviewLoopState(agentHome(stateRoot, 'review-loop')).settled).map(v => `${v.pr}:${v.disposition}`).sort();
  const results = [S1.pr, S2.pr].map(pr => { const r = review(pr); return `${pr}:${r?.verdict ?? 'none'}:${r?.securityFindings.length ?? -1}`; });
  if (!same(results, [`${S1.pr}:FAIL:1`, `${S2.pr}:PASS:0`])) return fail('ledger-results', `seed ${seed} ${engine}: ${JSON.stringify({ results, settled })}`);

  // ── the butler reads the reviews back ──
  const t2 = await tick(cells.filter(c => c.id === S1.id || c.id === S2.id)); // the 5 ordinary cells are green since tick 1
  const held = readHolds(holdRoot, NOW).filter(h => h.state === 'active');
  if (!same(t2.signed, [S2.id])) return fail('t2-signed', `seed ${seed} ${engine}: ${JSON.stringify(t2)}`);
  if (held.length !== 1 || held[0]!.policy !== VETO_POLICY_ROW || held[0]!.createdBy !== 'JUDGE-BUTLER' || !same(held[0]!.cells, [S1.id.toUpperCase()]) || !held[0]!.reason.startsWith(`거부권 security-4 실결함 #${S1.pr}: `))
    return fail('security-hold', `seed ${seed} ${engine}: ${JSON.stringify(held)}`);
  const cards = mails.filter(m => m.key === `security:${S1.id}`);
  if (cards.length !== 1 || cards[0]!.to !== 'OP' || !cards[0]!.body.startsWith(`[판정 집사 · 거부권] ${S1.id} #${S1.pr} — security-4`) || !cards[0]!.body.includes(`HOLD: ${held[0]!.id}`))
    return fail('op-card', `seed ${seed} ${engine}: ${JSON.stringify(mails)}`);
  if (!(t2.evidence[S2.id] ?? '').includes('보안 4종 경로 Terra pass 지적 0')) return fail('sign-line', `seed ${seed} ${engine}: ${t2.evidence[S2.id]}`);
  const tab = judgeTabMail([...mails, ...loopMails]);
  if (tab.length) return fail('judge-tab-mail', `seed ${seed} ${engine}: ${JSON.stringify(tab)}`);
  ctx.recorder.event('jud-kingdom-loop:sec-loop', { seed, engine, signed: t2.signed.length, hold: held[0]!.id, picks });
  return null;
}

async function oneDay(seed: number, engine: SimWorldEngine, ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const root = join(ctx.universeRoot, `jk-day-${engine}-s${seed}`);
  const r = await runJudKingdomDay({
    stateRoot: root,
    seed,
    engine,
    days: 1,
    greenCount: 20,
    securityCount: 3,
    e4Count: 5,
    holdCount: 1,
    faults: {
      duplicateCell: `JKD${seed}-GREEN-01`,
    },
  });
  if (
    r.judTabsActive !== 0
    || r.judTabMailCount !== 0
    || r.counts.greenSigned !== 20
    || r.counts.securityReviewed !== 3
    || r.counts.securityVetoHolds !== 1
    || r.counts.securityCleanSigned !== 2
    || r.counts.e4Executed !== 5
    || r.counts.e4Signed !== 5
    || r.counts.holdRespected !== 1
    || !r.shadowAgreement.operationalSwitchReady
    || r.duplicateObserved.length !== 1
    || !r.duplicateObserved[0]?.signedOnce
  ) {
    return fail('jk-one-day-mismatch', `seed ${seed} ${engine}: ${JSON.stringify(r)}`);
  }

  // Verify mid-day restart + read/write failure injection inside the same scene universe.
  const restartReceipt = await runJudKingdomDay({
    stateRoot: join(root, 'restart'),
    seed,
    engine,
    days: 1,
    greenCount: 4,
    securityCount: 2,
    e4Count: 2,
    holdCount: 1,
    faults: { midDayRestart: true },
  });
  if (
    !restartReceipt.restartSummary.performed
    || restartReceipt.restartSummary.preRestartSigned <= 0
    || restartReceipt.restartSummary.postRestartSigned <= 0
    || restartReceipt.counts.greenSigned !== 4
    || restartReceipt.counts.e4Executed !== 2
    || restartReceipt.counts.holdRespected !== 1
  ) {
    return fail('jk-one-day-restart-mismatch', `seed ${seed} ${engine}: ${JSON.stringify(restartReceipt.restartSummary)}`);
  }

  const faultReceipt = await runJudKingdomDay({
    stateRoot: join(root, 'faults'),
    seed,
    engine,
    days: 1,
    greenCount: 3,
    securityCount: 0,
    e4Count: 0,
    holdCount: 0,
    faults: {
      eventReadFailureCell: `JKD${seed}-GREEN-01`,
      ledgerWriteFailureCell: `JKD${seed}-GREEN-02`,
    },
  });
  if (
    faultReceipt.readFailures.length !== 1
    || faultReceipt.writeFailures.length !== 1
    || faultReceipt.counts.greenSigned !== 1
    || faultReceipt.signedCells.includes(`JKD${seed}-GREEN-01`)
    || faultReceipt.signedCells.includes(`JKD${seed}-GREEN-02`)
  ) {
    return fail('jk-one-day-faults-mismatch', `seed ${seed} ${engine}: ${JSON.stringify(faultReceipt)}`);
  }

  ctx.recorder.event('jud-kingdom-loop:one-day', {
    seed,
    engine,
    greenSigned: r.counts.greenSigned,
    securityReviewed: r.counts.securityReviewed,
    e4Executed: r.counts.e4Executed,
    holdRespected: r.counts.holdRespected,
    shadowPct: r.shadowAgreement.agreementPct,
  });
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JK-SEC-LOOP',
    title: 'JUD kingdom as loops: 7 cells (5 ordinary · 2 security-4) → butler signs 5 · requests 2 security-only judgments in the review ledger → review loop picks a reviewer of another model family than the author (claude-authored → claude-acp · no claude signal since 12-03 · agy-authored → claude-acp) · real defect → one 보안 HOLD + ONE OP card · clean → signed · judge tab mail 0',
    async run(ctx) {
      if (!loadJudgeStandards().security4.reviewRequest?.context.includes('보안 4종')) return fail('policy', 'judge-standards.yaml security4.review_request.context missing');
      return scene(ctx, 'sec-loop', (seed, engine) => secLoop(seed, engine, ctx));
    },
  },
  {
    id: 'JK-ONE-DAY',
    title: 'JUD-LOOP-KINGDOM 1-day test-universe run (JUD tabs 0 · 20 green signed · 3 independent security-4 reviews · 5 E4 executed · 1 HOLD respected · shadow >=90% · read/write/duplicate/restart fault paths)',
    async run(ctx) {
      const out = await oneDay(ctx.seed, ctx.engine, ctx);
      return out ?? { ok: true };
    },
  },
];
