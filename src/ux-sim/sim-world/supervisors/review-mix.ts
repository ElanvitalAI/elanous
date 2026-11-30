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
// Literal expectations (OPS-RULES 11) · LLM 0 · no ssh · no mail. Seeds move only noise (PR base · usage under the line), never a verdict.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { parseClaudeHandsPolicy, type FuelSample } from '../../../kit/claude-hands/index.js';
import {
  decideReviewer, parseReviewMixPolicy, pickClaudeAccount, type ClaudeAccountState, type ClaudePick, type ReviewDecision, type ReviewSignals,
} from '../../../kit/review-mix/index.js';
import { liveReviewDecision } from '../../../kit/review-mix/live.js';
import { pickRoute } from '../../../llm-route/router.js';
import { DEFAULT_ROUTE_POLICY } from '../../../llm-route/route-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const mixDoc = parse(readFileSync(join(repo, 'graphs/policies/review-mix.yaml'), 'utf8')) as Record<string, unknown>;
export const policy = parseReviewMixPolicy(mixDoc);
const handsDoc = parse(readFileSync(join(repo, 'graphs/policies/claude-hands.yaml'), 'utf8')) as Record<string, unknown>;
const hands = parseClaudeHandsPolicy(handsDoc);
const MIN = 60_000; // not-policy: one minute in ms (scenario clock unit)
const DAY = 86_400_000; // not-policy: one day in ms (scenario clock unit)
/** Monday 11-30 09:00 KST — the scene clock. */
const T0 = Date.parse('2026-11-30T00:00:00.000Z');

const okClaude: ClaudePick = { account: 'default', home: '/h/.claude', looked: [], unmeasured: false };
const noClaude: ClaudePick = { account: null, home: null, looked: [{ account: 'default', resetAt: null, resetFrom: 'none', verdict: 'overage — skipped' }], unmeasured: false };
const signals = (over: Partial<ReviewSignals> = {}): ReviewSignals => ({ codexLevel: 'L0', claude: okClaude, grokUsable: true, ...over });
const prsFrom = (ctx: SimWorldScenarioContext): number[] => { const base = 40000 + Math.floor(ctx.random() * 900); return Array.from({ length: 10 }, (_, i) => base + i); };
const tally = (ds: readonly ReviewDecision[]): string => {
  const n = (r: string) => ds.filter((d) => (d.reviewer ?? 'none') === r).length;
  return `terra ${n('terra')} · claude-acp ${n('claude-acp')} · grok ${n('grok')} · none ${n('none')}`;
};
const glmIn = (ds: readonly ReviewDecision[]): number => ds.filter((d) => [d.reviewer ?? '', ...d.order].some((r) => r.toLowerCase().includes('glm'))).length;

async function split(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prs = prsFrom(ctx);
  const ds = prs.map((pr) => decideReviewer({ pr, policy, signals: signals() }));
  if (tally(ds) !== 'terra 5 · claude-acp 5 · grok 0 · none 0') return fail('S1-five-five', tally(ds));
  // Re-reviews: the head never enters the decision — the same PR asked again (any round, any signals that leave both open) is the same.
  for (const pr of prs) {
    const again = [decideReviewer({ pr, policy, signals: signals({ grokUsable: false }) }), decideReviewer({ pr, policy, signals: signals({ codexLevel: 'L2' }) })];
    const first = ds.find((d) => d.pr === pr)!.reviewer;
    if (again.some((d) => d.reviewer !== first)) return fail('S2-sticky', { pr, first, again: again.map((d) => d.reviewer) });
  }
  // The fingerprint names the reviewer, the mix and the slot.
  const even = ds.find((d) => d.pr % 2 === 0)!;
  if (even.fingerprint !== `reviewer=terra · primary=terra · mix=terra:50/claude-acp:50 · slot=0/2 · pr=${even.pr}`) return fail('S3-fingerprint', even.fingerprint);
  const odd = ds.find((d) => d.pr % 2 === 1)!;
  if (odd.fingerprint !== `reviewer=claude-acp · primary=claude-acp · mix=terra:50/claude-acp:50 · slot=1/2 · pr=${odd.pr} · account=default`) return fail('S4-fingerprint', odd.fingerprint);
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
    ['B1-codex-L3', run(signals({ codexLevel: 'L3' })), 'terra 0 · claude-acp 10 · grok 0 · none 0'],
    ['B2-claude-limit', run(signals({ claude: noClaude })), 'terra 10 · claude-acp 0 · grok 0 · none 0'],
    ['B3-both-grok', run(signals({ codexLevel: 'L3', claude: noClaude })), 'terra 0 · claude-acp 0 · grok 10 · none 0'],
    ['B4-all-out', run(signals({ codexLevel: 'L3', claude: noClaude, grokUsable: false })), 'terra 0 · claude-acp 0 · grok 0 · none 10'],
    ['B5-codex-L2-open', run(signals({ codexLevel: 'L2' })), 'terra 5 · claude-acp 5 · grok 0 · none 0'],
  ];
  for (const [id, ds, want] of rows) {
    if (tally(ds) !== want) return fail(id, tally(ds));
    if (glmIn(ds)) return fail(`${id}-glm`, glmIn(ds));
  }
  // The router never tries a blocked reviewer's routes: excluded, its pick is the decision's engine (grok via the all-terra-down rule).
  for (const [id, ds] of [['R1-codex-L3', rows[0]![1]], ['R2-claude-limit', rows[1]![1]], ['R3-both', rows[2]![1]]] as const) {
    for (const d of ds) {
      const exclude = Object.entries(DEFAULT_ROUTE_POLICY.routes).filter(([, r]) => Object.hasOwn(d.blocked, r.engine)).map(([k]) => k);
      const p = pickRoute({ policy: DEFAULT_ROUTE_POLICY, use: 'review', usage: [], health: {}, nowMs: T0, prefer: d.order, exclude });
      if ((p.def?.engine ?? 'none') !== d.reviewer) return fail(id, { pr: d.pr, decision: d.reviewer, router: p.route, skipped: p.skipped });
      if (p.def && p.def.engine.includes('glm')) return fail(`${id}-glm`, p.route);
    }
  }
  // The decision line says why (one line, every block with its reason).
  const line = rows[2]![1][0]!.line;
  if (!/→ grok · terra blocked: codex L3 ≥ L3 · claude-acp blocked: no Claude account \(default: overage — skipped\)$/u.test(line)) return fail('B6-line', line);
  return { ok: true };
}

const sample = (account: string, used: number, resetIn: number, extra: Partial<FuelSample> = {}): FuelSample => ({
  account, at: T0 - 5 * MIN, status: 'allowed', overage: false,
  windows: { seven_day: { used, resetsAt: T0 + resetIn, status: 'allowed' } }, ...extra,
});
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
    // No samples: the reset_hint weekday orders (Monday 09:00 KST now → wed before fri).
    ['P6-hint-orders', pick([acct('fri', true, null, 'fri'), acct('wed', true, null, 'wed')]), 'wed'],
    ['P7-all-out', pick([acct('mon', true, sample('mon', 0.97, 2 * DAY)), acct('wed', false, null, 'wed')]), null],
  ];
  for (const [id, got, want] of rows) if (got.account !== want) return fail(id, { got: got.account, want, looked: got.looked });
  if (!rows[0]![1].looked.map((l) => `${l.account}:${l.verdict}`).join(' | ').startsWith('fri:not logged in — skipped | wed:ok — chosen | mon:ok — later reset'))
    return fail('P8-looked', rows[0]![1].looked);
  // Every account out → the claude-acp half is blocked → its PRs go to terra.
  const prs = prsFrom(ctx);
  const ds = prs.map((pr) => decideReviewer({ pr, policy, signals: signals({ claude: rows[6]![1] }) }));
  if (tally(ds) !== 'terra 10 · claude-acp 0 · grok 0 · none 0') return fail('P9-pool-out-terra', tally(ds));
  // The live adapter: the shipped table (default · third), only ~/.claude logged in → third skipped; a missing sample is probed once,
  // and the probe's sample decides (the unlogged named account is never probed); a non-default account's home rides the ACP child env.
  const probes: string[] = [];
  const live = liveReviewDecision(prs[1]!, {
    stateRoot: '/nonexistent-sim-root', now: T0, policy, hands,
    loggedIn: (home, isDefault) => isDefault, codexLevel: () => 'L0', grokUsable: () => true,
    probe: (account, home, _isDefault, model) => { probes.push(`${account}@${home.split('/').pop()} ${model}`); return sample(account, 0.01, 3 * DAY); },
  });
  if (probes.join(',') !== 'default@.claude haiku') return fail('L1-probe-once', probes);
  if (live.reviewer !== (prs[1]! % 2 ? 'claude-acp' : 'terra') || live.claudeAccount !== 'default' || Object.keys(live.env).length) return fail('L2-live', live);
  const looked = pickClaudeAccount({ accounts: [acct('default', true, sample('default', 0.01, 3 * DAY)), acct('second', false, null)], fuel, maxAgeMin: fuel.sampleMaxAgeMin, now: T0 }).looked;
  if (looked.map((l) => l.verdict).join(' | ') !== 'ok — chosen | not logged in — skipped') return fail('L3-unlogged-skipped', looked);
  const named = decideReviewer({ pr: 40001, policy, defaultHome: '/h/.claude-default', signals: signals({ claude: { account: 'second', home: '/h/.claude-second', looked: [], unmeasured: false } }) });
  if (JSON.stringify(named.env) !== '{"CLAUDE_CONFIG_DIR":"/h/.claude-second"}') return fail('L4-env', named.env);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'REVIEW-MIX-SPLIT', title: 'review mix 50:50 — 10 consecutive PRs → 5 terra : 5 claude-acp · a PR keeps its reviewer on every re-review · the router follows the decision · GLM 0 (a GLM policy is refused)', run: split },
  { id: 'REVIEW-MIX-BLOCKED', title: 'review mix blocks — codex L3 → all claude-acp · Claude pool at its limit → all terra · both → grok · grok out → none · GLM 0', run: blocked },
  { id: 'REVIEW-MIX-CLAUDE-POOL', title: 'Claude account pool — reset-nearest first · ≥95% / overage / rejected → next · not logged in → skipped · hint orders unsampled · all out → terra · live probe once', run: pool },
];
