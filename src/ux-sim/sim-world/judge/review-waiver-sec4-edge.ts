// DELEGATION-SEC4-EDGE (대표 12-06 15:4x «면제하려면 이 한 줄을 실행해 달라 — 언제까지 제가 터미널에서 타이핑해야 하나요?») — the real
// review-waiver graph over a land universe shaped like 12-06 06:3xZ: #42967 / #42981 touched a security-4 path (remote-exec), Terra
// found 0 security findings, the residual must-fixes were edge, and the own tick never measured them (listing 292 PRs spent the
// whole collect half: «measured 0 · deferred 89»). Scenes:
//   ① sec4 path · 0 security findings · edge must-fix · dispositions · independent claude check «edge» → DELEGATION waiver (row leads
//     with the check evidence) ⊕ audit evidence ⊕ one OP notice (a failed delivery is audited and retried next run)
//   ② sec4 path · 1 security finding → no waiver · one 대표 card (Telegram YES / NO)
//   ③ secret-store path → no waiver · one 대표 card · the LLM is never asked
//   ④ head moved after the rationale comment → no waiver (judged again next tick)
//   ⑤ independent LLM unavailable → rule fallback refuses → one 대표 card
//   ⑥ the check answered by the reviewer's own family (codex for a Terra review) → doubt → one 대표 card
//   ⑦ listing the open PRs costs 80 s on the run clock → still ≥ run.measure_min_per_run admissions measured
// No shadow mode.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { parseReviewWaiverPolicy, readAudit, runReviewWaiver, type ReviewWaiverPorts, type Sec4Llm } from '../../../land-graph/review-waiver.js';
import { DEFAULT_LLM } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario } from '../types.js';
import { HOLD_TEXT, policyText } from './review-waiver-collect-prefilter.js';

export const SEC4_RULE_TEXT = `
security4_rule:
  enabled: true
  always_crown_classes: [auth, secret]
  always_crown_paths: ['^src/land-graph/(review-waiver|review-hold)[^/]*\\.ts$']
  require_dispositions: true
  check:
    timeout_ms: 5000
    reason_chars: 200
    reviewer_families: { codex: '(^|[/:_-])(gpt|terra|sol|luna|codex|openai)', claude: '(^|[/:_-])(claude|opus|sonnet|haiku)', glm: '(^|[/:_-])(glm|z-ai)' }
    forbidden_families: [glm]
    brain_by_reviewer_family: { codex: claude-acp, claude: terra-default }
    cache_min: 120
  notice_to: OP
`;
const H = (c: string) => c.repeat(40);
const FAIL_AT = '2026-12-06T05:20:00Z';
const NOW = new Date('2026-12-06T06:40:00Z');
// The reviewer and the answering models come from the resource facts (no model literal): a Terra review · claude / terra answers.
const routeModel = (id: string): string => { const r = (DEFAULT_LLM.routes as Record<string, { provider: string; model: string }>)[id]!; return `${r.provider === 'codex' ? 'openai-codex' : r.provider}/${r.model}`; };
const EDGE = 67001, SECURITY = 67002, SECRET = 67003, MOVED = 67004, NO_LLM = 67005, SAME_FAMILY = 67006;
const MUST = ['terminateWindows ignores the policy grace before taskkill /F', 'lstart is compared at one-second resolution'];
const RATIONALE = '[review-over-strict]\n1. [out-of-scope] Windows grace — FU ONE-KILL-LIVE\n2. [over-strict] lstart seconds is the platform resolution';

const answer = (verdicts: string) => JSON.stringify({ verdicts, reasons: 'Windows grace timing is robustness, not privilege or injection || clock resolution affects matching only', outcome: verdicts.split(',').every(v => v.trim() === 'edge') ? 'edge' : 'doubt' });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DELEGATION-SEC4-EDGE',
  title: 'Security-4 PR with 0 security findings and edge must-fixes → delegation waiver (independent check) · security / secret-store / no LLM / same family → one 👑 card · moved head → none · slow listing still measures',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-waiver-sec4');
    const text = `${policyText(new Date(NOW.getTime() + 30 * 86_400_000).toISOString())}${SEC4_RULE_TEXT}`
      .replace('classes: { over-strict: Overly strict }', 'classes: { over-strict: Overly strict, out-of-scope: Out of scope }')
      .replace('admission_cache_min: 30 }', 'admission_cache_min: 30, measure_min_per_run: 3 }');
    const policy = parseReviewWaiverPolicy(text);
    const REVIEWER = (DEFAULT_LLM.routes as Record<string, { model: string }>)['terra-default']!.model;
    const CLAUDE = routeModel(policy.security4Rule!.check.brainByReviewerFamily.codex!);
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => NOW, resolveVersion: () => ({ released: '0.4.6', dev: '0.4.7-dev.0' }) as never });
    const files: Record<number, string[]> = {
      [EDGE]: ['src/shell-primitive/terminate-tree.ts'], [SECURITY]: ['src/shell-primitive/run.ts'], [SECRET]: ['src/secret/vault.ts', 'src/shell-primitive/run.ts'],
      [MOVED]: ['src/shell-primitive/stop.ts'], [NO_LLM]: ['src/pty/stop.ts'], [SAME_FAMILY]: ['src/ssh/run.ts'],
    };
    const pr = (n: number, head = H('a')): PrInfo => ({ number: n, head, base: 'main', draft: false, state: 'OPEN', title: `sim sec4 ${n}`, author: 'SIM', files: files[n] ?? ['src/sim/x.ts'] });
    const prs = [EDGE, SECURITY, SECRET, MOVED, NO_LLM, SAME_FAMILY].map(n => pr(n));
    const asked: { pr: number; brain: string }[] = [];
    const notices: { to: string; text: string }[] = [];
    let current = 0;
    // The independent LLM per scene: claude answers edge · NO_LLM has none · SAME_FAMILY is answered by codex.
    const sec4Llm: Sec4Llm = (brain) => {
      const n = current;
      if (n === NO_LLM) return null;
      return async (prompt) => {
        asked.push({ pr: n, brain });
        if (!prompt.includes(MUST[0]!)) throw new Error('findings missing from the prompt');
        return { text: answer('edge,edge'), model: n === SAME_FAMILY ? routeModel('terra-default') : CLAUDE };
      };
    };
    let wall = 0;
    let noticeFailedOnce = false;
    const ports: ReviewWaiverPorts = {
      now: () => NOW, stateRoot: root, clock: () => wall,
      // ⑦ listing costs 80 s of the 120 s budget (12-06 06:33Z: collect 82 s · measured 0).
      listPrs: async () => { wall += 80_000; return prs; },
      hasFail: () => true,
      admission: (p) => { wall += 1_000; return reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
        pregateSecurity: { status: 'GREEN', candidates: 0 }, reviews: [{ head: p.head, verdict: 'FAIL', reviewer: REVIEWER, at: FAIL_AT }],
        waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }) }, hold); },
      pregate: (p) => ({ status: 'GREEN', head: p.head, carried: false }),
      review: (n) => { current = n; return { securityFindings: n === SECURITY ? ['remote-exec: argv built from an unvalidated PR title'] : [], mustFix: MUST, reviewer: REVIEWER, failAt: FAIL_AT }; },
      securityPathContact: (p) => p.files.some(f => /^src\/(shell-primitive|pty|ssh|secret)\//.test(f)),
      comments: async (n) => [{ at: '2026-12-06T05:40:00Z', author: 'claude-op', url: `https://example.test/pull/${n}#c`, text: RATIONALE }],
      comment: async () => true,
      prState: async () => 'OPEN',
      prNow: async (n) => (n === MOVED ? pr(MOVED, H('b')) : prs.find(p => p.number === n) ?? null),
      prUrl: (n) => `https://example.test/pull/${n}`, diffStats: () => '2 files changed',
      ledger, cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'],
      sendBack: async () => ({ mailed: true, commented: true }), digest: async () => true,
      reviewHoldPolicy: () => hold, callLLM: null, sec4Llm,
      // The first delivery fails (mail door down): audited, then retried on the next run.
      notice: (to, t) => { if (!noticeFailedOnce) { noticeFailedOnce = true; throw new Error('mail door down'); } notices.push({ to, text: t }); },
    };
    // The handlers judge PRs one after another: `current` follows the review read of the PR being judged.
    const r = await runReviewWaiver(ports, policy, { root: join(root, 'graph-state') });
    // A second run delivers the notice that failed (nothing new to waive).
    await runReviewWaiver(ports, policy, { root: join(root, 'graph-state-2') });
    const audit = readAudit(root, policy);
    const cards = ledger.list({ status: 'all' });
    const cardFor = (n: number) => cards.find(e => e.refs?.includes(`pr:${n}`));
    const waivers = (n: number) => readReviewWaivers(root, hold, n);
    const rawRow = (n: number) => (readFileSync(join(root, hold.waiverLedger), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { pr: number; evidence?: { sec4?: { findings?: { reason: string }[] } } })).find(r => r.pr === n);
    ctx.recorder.event('review-waiver-sec4:run', { status: r.status, timing: r.timing, waived: r.waived.map(w => w.pr), escalated: r.escalated.map(e => [e.pr, e.reasons]),
      waiting: r.waiting, asked, notices, audit: audit.map(a => [a.pr, a.outcome, a.why ?? '']) });

    const edgeAudit = audit.find(a => a.pr === EDGE && a.outcome === 'auto-waived') as { sec4?: { model?: string; findings?: unknown[] } } | undefined;
    const problems = [
      // ⑦
      (r.timing?.measured ?? 0) < policy.run.measureMinPerRun ? `slow listing: measured ${r.timing?.measured ?? 0} (want ≥ ${policy.run.measureMinPerRun})` : '',
      // ①
      !waivers(EDGE).some(w => w.by === 'DELEGATION:SIM-OVER-STRICT' && w.head === H('a')) ? `${EDGE}: no DELEGATION waiver` : '',
      // The land train's admission (review-hold.ts) admits the head on that row.
      ports.admission(prs[0]!)?.admit !== true ? `${EDGE}: the train admission still refuses after the waiver` : '',
      !edgeAudit?.sec4 || edgeAudit.sec4.model !== CLAUDE || edgeAudit.sec4.findings?.length !== MUST.length ? `${EDGE}: audit row has no sec4 evidence` : '',
      notices.filter(x => x.to === 'OP' && x.text.includes(`#${EDGE}`)).length !== 1 ? `${EDGE}: want exactly one OP notice (${notices.length})` : '',
      !audit.some(a => a.pr === EDGE && a.outcome === 'sec4-notice-failed') || !audit.some(a => a.pr === EDGE && a.outcome === 'sec4-notice-sent') ? `${EDGE}: failed notice was not audited and retried` : '',
      rawRow(EDGE)?.evidence?.sec4?.findings?.length !== MUST.length || rawRow(EDGE)!.evidence!.sec4!.findings!.some(f => !f.reason) ? `${EDGE}: the waiver row lacks the per-finding sec4 reasons` : '',
      !waivers(EDGE)[0]?.reason.startsWith(`sec4 edge ${MUST.length}/${MUST.length} by ${CLAUDE}`) ? `${EDGE}: the waiver row does not lead with the sec4 evidence` : '',
      !asked.some(a => a.pr === EDGE && a.brain === 'claude-acp') ? `${EDGE}: the check did not ask the claude brain for a Terra review` : '',
      // ②
      waivers(SECURITY).length || !cardFor(SECURITY) ? `${SECURITY}: security finding was waived or got no card` : '',
      // ③
      waivers(SECRET).length || !cardFor(SECRET) ? `${SECRET}: secret-store path was waived or got no card` : '',
      asked.some(a => a.pr === SECRET) ? `${SECRET}: the LLM was asked for an always-crown path` : '',
      // ④
      waivers(MOVED).length || cardFor(MOVED) ? `${MOVED}: moved head was waived or carded` : '',
      // ⑤
      waivers(NO_LLM).length || !cardFor(NO_LLM) ? `${NO_LLM}: no LLM was waived or got no card` : '',
      // ⑥
      waivers(SAME_FAMILY).length || !cardFor(SAME_FAMILY) ? `${SAME_FAMILY}: same-family answer was waived or got no card` : '',
      // Every card is one tap (YES / NO options) — never «type this command».
      cards.some(e => e.options.length !== 2) ? 'a card is not a YES / NO decision' : '',
    ].filter(Boolean);
    if (problems.length) return { ok: false, diff: problems.join(' · '), reason: problems[0]! };
    return { ok: true };
  },
}];
