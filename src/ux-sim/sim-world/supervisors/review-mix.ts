// SIM-WORLD supervisors · REVIEW-MIX-CLAUDE-ACP-HALF (대표 11-30 08:0x «리뷰도 Claude ACP 리뷰를 이제 반은 섞어서» ⊕ 08:1x «Claude
// 계정 풀 · 리셋이 가장 가까운 계정부터 · 95%+·overage 면 다음 · 미로그인 건너뜀»). The shipped policies (graphs/policies/review-mix.yaml ⊕
// claude-hands.yaml) over the product's kit (src/kit/review-mix · its live adapter) and the product's router (src/llm-route/router.ts
// pickRoute — the `eln review` door). Only the outside is faked (clock · codex level · Claude samples · login · grok usage).
//   REVIEW-MIX-SPLIT        10 consecutive PRs → 5 terra : 5 claude-acp · every re-review of a PR (any head) keeps its reviewer ·
//                           the router's first route follows the decision · GLM 0 (and a policy naming GLM is refused)
//   REVIEW-MIX-BLOCKED      codex L3 → all 10 claude-acp · Claude pool at its limit → all 10 terra · both → grok (<70%) · grok out
//                           too → none (waiver path) · GLM 0 in every case
//   REVIEW-MIX-CLAUDE-POOL  reset-nearest account first · seven_day ≥ 95% → next · overage → next · not logged in → skipped ·
//                           no sample → reset_hint orders · every account out → the PR goes to terra · a stale sample is probed once
//   (12-01 06:0x·06:1x) the shipped mix is terra 0 · claude-acp 50 · gemini-acp 50 · when_blocked [grok, terra]:
//   REVIEW-MIX-SPLIT        → 5 claude-acp : 5 gemini-acp · terra never primary
//   REVIEW-MIX-BLOCKED      → Claude pool out → all gemini-acp · agy limit → all claude-acp · both ACP out → grok · grok out too →
//                             terra · codex L3 as well → none
//   REVIEW-MIX-GEMINI-ACP   an agy quota/limit failure blocks gemini-acp until its reset (or usage_limit_block_min) · other failures
//                           do not · no agy → blocked · a passed reset → open again
// Literal expectations (OPS-RULES 11) · LLM 0 · no ssh · no mail. Seeds move only noise (PR base · usage under the line), never a verdict.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseClaudeHandsPolicy, type FuelSample } from '../../../kit/claude-hands/index.js';
import {
  decideReviewer, parseReviewMixPolicy, pickClaudeAccount, type ClaudeAccountState, type ClaudePick, type ReviewDecision, type ReviewSignals,
} from '../../../kit/review-mix/index.js';
import { liveGeminiBlocked, liveReviewDecision, recordReviewerFailure } from '../../../kit/review-mix/live.js';
import { pickRoute } from '../../../llm-route/router.js';
import { DEFAULT_ROUTE_POLICY } from '../../../llm-route/route-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { llmPackView } from '../../../kit/resource-facts/llm-pack.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const mixDoc = llmPackView('review-mix');
// REVIEW-SUPPLY-ADAPTIVE (대표 12-17): the shipped review split is adaptive (roles.yaml review = allowed set ⊕ base) — these scenes test the
// decision LOGIC (slot · sticky · blocked → other half → when_blocked · Claude pool · agy block) over the 12-01 ACP pair column, pinned
// here (claude-acp 50 : gemini-acp 50 ⇢ grok ⇢ terra · fixed). The adaptive split has its own scenes (kit/review-mix/supply.sim.test.ts).
export const policy = { ...parseReviewMixPolicy(mixDoc), mix: { terra: 0, 'claude-acp': 50, 'gemini-acp': 50 }, whenBlocked: ['grok', 'terra'] as const, adaptive: undefined };
const handsDoc = llmPackView('claude-hands');
const hands = parseClaudeHandsPolicy(handsDoc);
const MIN = 60_000; // not-policy: one minute in ms (scenario clock unit)
const DAY = 86_400_000; // not-policy: one day in ms (scenario clock unit)
/** Monday 11-30 09:00 KST — the scene clock. */
const T0 = Date.parse('2026-11-30T00:00:00.000Z');

const okClaude: ClaudePick = { account: 'default', home: '/h/.claude', looked: [], unmeasured: false };
const noClaude: ClaudePick = { account: null, home: null, looked: [{ account: 'default', resetAt: null, resetFrom: 'none', verdict: 'overage — skipped' }], unmeasured: false };
const signals = (over: Partial<ReviewSignals> = {}): ReviewSignals => ({ codexLevel: 'L0', claude: okClaude, grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null, ...over });
const agyOut = 'agy usage limit until 2026-11-30T05:00:00.000Z';
const prsFrom = (ctx: SimWorldScenarioContext): number[] => { const base = 40000 + Math.floor(ctx.random() * 900); return Array.from({ length: 10 }, (_, i) => base + i); };
const tally = (ds: readonly ReviewDecision[]): string => {
  const n = (r: string) => ds.filter((d) => (d.reviewer ?? 'none') === r).length;
  return `terra ${n('terra')} · claude-acp ${n('claude-acp')} · gemini-acp ${n('gemini-acp')} · grok ${n('grok')} · none ${n('none')}`;
};
const glmIn = (ds: readonly ReviewDecision[]): number => ds.filter((d) => [d.reviewer ?? '', ...d.order].some((r) => r.toLowerCase().includes('glm'))).length;

async function split(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prs = prsFrom(ctx);
  const ds = prs.map((pr) => decideReviewer({ pr, policy, signals: signals() }));
  if (tally(ds) !== 'terra 0 · claude-acp 5 · gemini-acp 5 · grok 0 · none 0') return fail('S1-five-five', tally(ds));
  // Re-reviews: the head never enters the decision — the same PR asked again (any round, any signals that leave both open) is the same.
  for (const pr of prs) {
    const again = [decideReviewer({ pr, policy, signals: signals({ grokUsable: false, weeklyUsableAt: () => false }) }), decideReviewer({ pr, policy, signals: signals({ codexLevel: 'L2' }) })];
    const first = ds.find((d) => d.pr === pr)!.reviewer;
    if (again.some((d) => d.reviewer !== first)) return fail('S2-sticky', { pr, first, again: again.map((d) => d.reviewer) });
  }
  // The fingerprint names the reviewer, the mix and the slot.
  const even = ds.find((d) => d.pr % 2 === 0)!;
  if (even.fingerprint !== `reviewer=claude-acp · primary=claude-acp · mix=terra:0/claude-acp:50/gemini-acp:50 · slot=0/2 · pr=${even.pr} · account=default`) return fail('S3-fingerprint', even.fingerprint);
  const odd = ds.find((d) => d.pr % 2 === 1)!;
  if (odd.fingerprint !== `reviewer=gemini-acp · primary=gemini-acp · mix=terra:0/claude-acp:50/gemini-acp:50 · slot=1/2 · pr=${odd.pr}`) return fail('S4-fingerprint', odd.fingerprint);
  // The router (the `eln review` door) puts the decision's engine first.
  for (const d of ds) {
    const p = pickRoute({ policy: DEFAULT_ROUTE_POLICY, use: 'review', usage: [], health: {}, nowMs: T0, prefer: d.order });
    const engine = p.def?.engine ?? 'none';
    if (engine !== d.reviewer) return fail('S5-router-follows', { pr: d.pr, decision: d.reviewer, router: `${p.route} ${engine}` });
  }
  if (glmIn(ds)) return fail('S6-glm', glmIn(ds));
  // A policy that names GLM anywhere is refused — in the mix, in a reviewer's flags, or by dropping glm from forbid.
  const refused = [
    { ...mixDoc, review_mix: { terra: 50, 'claude-acp': 25, glm: 25 } },
    { ...mixDoc, reviewers: { ...(mixDoc.reviewers as object), terra: { engine: 'glm' } } },
    { ...mixDoc, forbid: ['zai'] },
  ].map((doc) => { try { parseReviewMixPolicy(doc); return 'accepted'; } catch (e) { return (e as Error).message; } });
  const want = ['review-mix policy: invalid review_mix.glm (forbidden reviewer)', 'review-mix policy: invalid reviewers.terra (forbidden engine)', 'review-mix policy: invalid forbid (glm must stay forbidden — CEO 11-01)'];
  if (JSON.stringify(refused) !== JSON.stringify(want)) return fail('S7-glm-refused', refused);
  return { ok: true };
}

async function blocked(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prs = prsFrom(ctx);
  const run = (s: ReviewSignals) => prs.map((pr) => decideReviewer({ pr, policy, signals: s }));
  const rows: Array<[string, ReviewDecision[], string]> = [
    ['B1-codex-L3', run(signals({ codexLevel: 'L3' })), 'terra 0 · claude-acp 5 · gemini-acp 5 · grok 0 · none 0'],
    ['B2-claude-limit', run(signals({ claude: noClaude })), 'terra 0 · claude-acp 0 · gemini-acp 10 · grok 0 · none 0'],
    ['B3-agy-limit', run(signals({ geminiBlocked: agyOut })), 'terra 0 · claude-acp 10 · gemini-acp 0 · grok 0 · none 0'],
    ['B4-both-acp-grok', run(signals({ claude: noClaude, geminiBlocked: agyOut })), 'terra 0 · claude-acp 0 · gemini-acp 0 · grok 10 · none 0'],
    ['B5-grok-out-terra', run(signals({ claude: noClaude, geminiBlocked: agyOut, grokUsable: false, weeklyUsableAt: () => false })), 'terra 10 · claude-acp 0 · gemini-acp 0 · grok 0 · none 0'],
    ['B6-all-out', run(signals({ codexLevel: 'L3', claude: noClaude, geminiBlocked: agyOut, grokUsable: false, weeklyUsableAt: () => false })), 'terra 0 · claude-acp 0 · gemini-acp 0 · grok 0 · none 10'],
  ];
  // Both ACP halves out: grok first, terra after it (when_blocked order).
  if (rows[3]![1].some((d) => d.order.join(',') !== 'grok,terra')) return fail('B7-fallback-order', rows[3]![1].map((d) => d.order));
  for (const [id, ds, want] of rows) {
    if (tally(ds) !== want) return fail(id, tally(ds));
    if (glmIn(ds)) return fail(`${id}-glm`, glmIn(ds));
  }
  // The router never tries a blocked reviewer's routes: excluded, its pick is the decision's engine (grok via the all-terra-down rule).
  for (const [id, ds] of [['R1-codex-L3', rows[0]![1]], ['R2-claude-limit', rows[1]![1]], ['R3-agy-limit', rows[2]![1]]] as const) {
    for (const d of ds) {
      const exclude = Object.entries(DEFAULT_ROUTE_POLICY.routes).filter(([, r]) => Object.hasOwn(d.blocked, r.engine)).map(([k]) => k);
      const p = pickRoute({ policy: DEFAULT_ROUTE_POLICY, use: 'review', usage: [], health: {}, nowMs: T0, prefer: d.order, exclude });
      if ((p.def?.engine ?? 'none') !== d.reviewer) return fail(id, { pr: d.pr, decision: d.reviewer, router: p.route, skipped: p.skipped });
      if (p.def && p.def.engine.includes('glm')) return fail(`${id}-glm`, p.route);
    }
  }
  // The decision line says why (one line, every block with its reason).
  const line = rows[3]![1][0]!.line;
  if (!line.endsWith(`→ grok · claude-acp blocked: no Claude account (default: overage — skipped) · gemini-acp blocked: ${agyOut}`)) return fail('B8-line', line);
  return { ok: true };
}

const sample = (account: string, used: number, resetIn: number, extra: Partial<FuelSample> = {}): FuelSample => ({
  account, at: T0 - 5 * MIN, status: 'allowed', overage: false,
  windows: { seven_day: { used, resetsAt: T0 + resetIn, status: 'allowed' } }, ...extra,
});
/** One distinct login per home — the probe is claimed only for an account whose identity is known (CLAUDE-ACCOUNT-SWITCH-LEDGER-SYNC). */
const simIdentity = (home: string): { email: string; orgId: string } => ({ email: `${home.replace(/\W+/gu, '-')}@example.invalid`, orgId: 'sim-org' });
const acct = (account: string, loggedIn: boolean, s: FuelSample | null, resetHint: ClaudeAccountState['resetHint'] = null): ClaudeAccountState => ({ account, home: `/h/.claude-${account}`, loggedIn, sample: s, resetHint });

async function pool(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const noise = ctx.random() * 0.2; // usage noise, always under the 0.95 line
  const fuel = hands.fuel;
  const pick = (accounts: ClaudeAccountState[]) => pickClaudeAccount({ accounts, fuel, maxAgeMin: fuel.sampleMaxAgeMin, now: T0 });
  const rows: Array<[string, ClaudePick, string | null]> = [
    // mon resets in 2 days · wed in 1 day · fri not logged in (resets soonest, by its tue hint) → wed first (unused share expires first).
    ['P1-reset-nearest', pick([acct('mon', true, sample('mon', 0.3 + noise, 2 * DAY)), acct('wed', true, sample('wed', 0.2 + noise, 1 * DAY)), acct('fri', false, null, 'tue')]), 'wed'],
    ['P2-95-next', pick([acct('mon', true, sample('mon', 0.3 + noise, 2 * DAY)), acct('wed', true, sample('wed', 0.96, 1 * DAY))]), 'mon'],
    ['P3-overage-next', pick([acct('mon', true, sample('mon', 0.3 + noise, 2 * DAY)), acct('wed', true, sample('wed', 0.1, 1 * DAY, { overage: true }))]), 'mon'],
    ['P4-rejected-next', pick([acct('mon', true, sample('mon', 0.3 + noise, 2 * DAY)), acct('wed', true, sample('wed', 0.5, 1 * DAY, { status: 'rejected', windows: { seven_day: { used: 0.5, resetsAt: T0 + DAY, status: 'rejected' } } }))]), 'mon'],
    ['P5-unlogged-skipped', pick([acct('fri', false, sample('fri', 0.1, DAY / 2)), acct('mon', true, sample('mon', 0.3 + noise, 2 * DAY))]), 'mon'],
    // REVIEW-CLAUDE-DEFAULT-1217: no sample at all = fail-closed (an unmeasured window is never spent blind) — a measured account wins.
    ['P6-no-sample-skipped', pick([acct('fri', true, null, 'fri'), acct('wed', true, null, 'wed')]), null],
    ['P6b-measured-over-unmeasured', pick([acct('wed', true, null, 'wed'), acct('mon', true, sample('mon', 0.3 + noise, 2 * DAY))]), 'mon'],
    // REVIEW-CLAUDE-DEFAULT-1217: five_hour used ≥ five_hour_hold (0.90) skips the account (the OP seat's 5-hour window).
    ['P6c-five-hour-hold', pick([acct('wed', true, sample('wed', 0.2, 1 * DAY, { windows: { seven_day: { used: 0.2, resetsAt: T0 + DAY, status: 'allowed' }, five_hour: { used: 0.93, resetsAt: T0 + 2 * 3_600_000, status: 'allowed' } } })), acct('mon', true, sample('mon', 0.3 + noise, 2 * DAY))]), 'mon'],
    ['P7-all-out', pick([acct('mon', true, sample('mon', 0.97, 2 * DAY)), acct('wed', false, null, 'wed')]), null],
  ];
  for (const [id, got, want] of rows) if (got.account !== want) return fail(id, { got: got.account, want, looked: got.looked });
  if (!rows[0]![1].looked.map((l) => `${l.account}:${l.verdict}`).join(' | ').startsWith('wed:ok — chosen | mon:ok — later reset | fri:not logged in — skipped'))
    return fail('P8-looked', rows[0]![1].looked);
  // Every account out → the claude-acp half is blocked → its PRs go to gemini-acp.
  const prs = prsFrom(ctx);
  const ds = prs.map((pr) => decideReviewer({ pr, policy, signals: signals({ claude: rows.find((r) => r[0] === 'P7-all-out')![1] }) }));
  if (tally(ds) !== 'terra 0 · claude-acp 0 · gemini-acp 10 · grok 0 · none 0') return fail('P9-pool-out-gemini', tally(ds));
  // The live adapter: the shipped table (default · third), only ~/.claude logged in → third skipped; a missing sample is probed once,
  // and the probe's sample decides (the unlogged named account is never probed); a non-default account's home rides the ACP child env.
  const probes: string[] = [];
  // REVIEW-SUPPLY-ADAPTIVE: a writable scratch root — the probe claim is written under a lock before the probe (#43194), and an
  // unwritable root claims nothing (no probe), so '/nonexistent-sim-root' measured no account at all.
  const probeRoot = mkdtempSync(join(tmpdir(), 'review-mix-probe-'));
  const live = liveReviewDecision(prs[1]!, {
    stateRoot: probeRoot, now: T0, policy, hands,
    loggedIn: (home, isDefault) => isDefault, identity: simIdentity, codexLevel: () => 'L0', grokUsable: () => true, geminiBlocked: () => null,
    probe: (account, home, _isDefault, model) => { probes.push(`${account}@${home.split('/').pop()} ${model}`); return sample(account, 0.01, 3 * DAY); },
  });
  rmSync(probeRoot, { recursive: true, force: true });
  if (probes.join(',') !== 'default@.claude haiku') return fail('L1-probe-once', probes);
  if (live.reviewer !== (prs[1]! % 2 ? 'gemini-acp' : 'claude-acp') || live.claudeAccount !== 'default' || Object.keys(live.env).length) return fail('L2-live', live);
  const looked = pickClaudeAccount({ accounts: [acct('default', true, sample('default', 0.01, 3 * DAY)), acct('second', false, null)], fuel, maxAgeMin: fuel.sampleMaxAgeMin, now: T0 }).looked;
  if (looked.map((l) => l.verdict).join(' | ') !== 'ok — chosen | not logged in — skipped') return fail('L3-unlogged-skipped', looked);
  const named = decideReviewer({ pr: 40001, policy, defaultHome: '/h/.claude-default', signals: signals({ claude: { account: 'second', home: '/h/.claude-second', looked: [], unmeasured: false } }) });
  if (JSON.stringify(named.env) !== '{"CLAUDE_CONFIG_DIR":"/h/.claude-second"}') return fail('L4-env', named.env);
  return { ok: true };
}

async function gemini(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'sim-review-mix-gemini-'));
  try {
    const at = T0 + Math.floor(ctx.random() * 10) * MIN; // when the failure lands (noise · never the verdict)
    const yes = () => true;
    if (liveGeminiBlocked(root, at, yes) !== null) return fail('G1-open', liveGeminiBlocked(root, at, yes));
    if (liveGeminiBlocked(root, at, () => false) !== 'agy not installed or no login home') return fail('G2-no-agy', liveGeminiBlocked(root, at, () => false));
    // A crash or a review that only lacked a verdict line: no block.
    for (const message of ['no-verdict-line', 'ACP handshake failed: spawn ENOENT']) {
      if (recordReviewerFailure({ stateRoot: root, reviewer: 'gemini-acp', message, now: at, policy }) !== null) return fail('G3-no-block', message);
    }
    if (recordReviewerFailure({ stateRoot: root, reviewer: 'claude-acp', message: 'RESOURCE_EXHAUSTED quota', now: at, policy }) !== null) return fail('G4-claude-not-here', 'claude');
    // A quota failure without a reset → blocked for usage_limit_block_min (60) from the failure, then open again.
    const block = recordReviewerFailure({ stateRoot: root, reviewer: 'gemini-acp', message: 'RESOURCE_EXHAUSTED: quota exceeded for GEMINI', now: at, policy });
    const until = new Date(at + 60 * MIN).toISOString();
    if (block !== `agy usage limit until ${until}`) return fail('G5-block', block);
    if (liveGeminiBlocked(root, at + 59 * MIN, yes) !== `agy usage limit until ${until}`) return fail('G6-in-force', liveGeminiBlocked(root, at + 59 * MIN, yes));
    if (liveGeminiBlocked(root, at + 61 * MIN, yes) !== null) return fail('G7-reopens', liveGeminiBlocked(root, at + 61 * MIN, yes));
    // The live decision reads the block: every PR goes to claude-acp while it holds.
    recordReviewerFailure({ stateRoot: root, reviewer: 'gemini-acp', message: 'RESOURCE_EXHAUSTED: quota exceeded for GEMINI', now: at, policy });
    const ds = prsFrom(ctx).map((pr) => liveReviewDecision(pr, { stateRoot: root, now: at + MIN, policy, hands, loggedIn: () => true, identity: simIdentity,
      probe: (account) => sample(account, 0.01, 3 * DAY), codexLevel: () => 'L0', grokUsable: () => true,
      geminiBlocked: () => liveGeminiBlocked(root, at + MIN, yes) }));
    if (tally(ds) !== 'terra 0 · claude-acp 10 · gemini-acp 0 · grok 0 · none 0') return fail('G8-live-moves', tally(ds));
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'REVIEW-MIX-SPLIT', title: 'review mix claude-acp 50 : gemini-acp 50 (terra 0) — 10 consecutive PRs → 5 : 5 · a PR keeps its reviewer on every re-review · the router follows the decision · GLM 0 (a GLM policy is refused)', run: split },
  { id: 'REVIEW-MIX-BLOCKED', title: 'review mix blocks — Claude pool out → all gemini-acp · agy limit → all claude-acp · both → grok → terra · all out → none · GLM 0', run: blocked },
  { id: 'REVIEW-MIX-CLAUDE-POOL', title: 'Claude account pool — reset-nearest first · ≥95% / overage / rejected → next · not logged in → skipped · hint orders unsampled · all out → gemini-acp · live probe once', run: pool },
  { id: 'REVIEW-MIX-GEMINI-ACP', title: 'gemini-acp (agy acp) block — quota/limit failure → blocked until reset or 60 min · other failures no block · no agy → blocked · live decision moves to claude-acp', run: gemini },
];
