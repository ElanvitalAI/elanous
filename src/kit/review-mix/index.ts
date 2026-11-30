// REVIEW-MIX-CLAUDE-ACP-HALF (대표 11-30 08:0x «리뷰도 Claude ACP 리뷰를 이제 반은 섞어서» ⊕ 08:1x «Claude 계정 풀 · 리셋 가까운 계정부터»).
// The ONE review-reviewer decision. Pure (no IO but the one policy read): graphs/policies/review-mix.yaml ⊕ the Claude account
// table of graphs/policies/claude-hands.yaml. Live signals are read by ./live.ts; sims and tests pass their own.
//
//   ① parseReviewMixPolicy / loadReviewMixPolicy — weights · sticky key · reviewer flags · block rule · fallback · forbid (GLM refused)
//   ② mixSlot                                    — PR number → its reviewer by weight (gcd-reduced · same PR = same reviewer)
//   ③ pickClaudeAccount                          — the Claude pool: reset-nearest first · skip unlogged / rejected / overage / ≥ stop_at
//   ④ decideReviewer                             — primary by slot → the other half when blocked → grok when both are → none
//   ⑤ reviewerFingerprint                        — `reviewer=<r> · mix=… · slot=… · pr=…` carried by every saved result
//
// 세 얼굴: 관측 = Decision.line (one line, every skip with its reason) ⊕ fingerprint in the saved result · 판단 근거 = the YAML ⊕
//          codex level ⊕ Claude samples ⊕ grok usage · 수복과 인계 = blocked → other half → grok → none (waiver path) · never GLM.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { WEEKDAYS, type ClaudeHandsPolicy, type FuelSample, type Weekday } from '../claude-hands/index.js';

export type MixReviewer = 'terra' | 'claude-acp';
export type Reviewer = MixReviewer | 'grok';
export const MIX_REVIEWERS: readonly MixReviewer[] = ['terra', 'claude-acp'];
const LEVELS = ['L0', 'L1', 'L2', 'L3'] as const;
export type CodexLevel = typeof LEVELS[number];

export interface ReviewMixPolicy {
  readonly mix: Readonly<Record<MixReviewer, number>>;
  readonly sticky: 'pr';
  /** How each reviewer runs: its model = the resource-facts LLM route of `engine`; with `acpBackend` it runs over ACP
   *  (`--acp --acp-backend <id> --acp-model <model>` — an explicit model so the responder reports it). */
  readonly reviewers: Readonly<Record<Reviewer, { readonly engine: string; readonly acpBackend?: string }>>;
  readonly terraBlockedAt: CodexLevel;
  readonly claudePool: { readonly order: 'reset-nearest'; readonly probeMaxAgeMin: number; readonly probeModel: string };
  readonly whenBothBlocked: 'grok' | null;
  readonly forbid: readonly string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Parse review-mix.yaml. Invalid → throws with its path. Any reviewer name or flag that names a forbidden family (GLM) throws. */
export function parseReviewMixPolicy(doc: unknown): ReviewMixPolicy {
  const v = isObj(doc) ? doc : {};
  const bad = (path: string): never => { throw new Error(`review-mix policy: invalid ${path}`); };
  if (v.version !== 1) bad('version');
  const forbid = Array.isArray(v.forbid) && v.forbid.every((x) => typeof x === 'string' && x.trim()) ? (v.forbid as string[]).map((x) => x.trim().toLowerCase()) : bad('forbid');
  if (!forbid.includes('glm')) bad('forbid (glm must stay forbidden — CEO 11-01)');
  const forbidden = (s: string) => forbid.some((f) => s.toLowerCase().includes(f));
  const mixRaw = isObj(v.review_mix) ? v.review_mix : bad('review_mix');
  for (const k of Object.keys(mixRaw)) {
    if (forbidden(k)) bad(`review_mix.${k} (forbidden reviewer)`);
    if (!(MIX_REVIEWERS as readonly string[]).includes(k)) bad(`review_mix.${k} (unknown reviewer — terra | claude-acp)`);
  }
  const w = (k: MixReviewer): number => {
    const n = mixRaw[k] ?? 0;
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : bad(`review_mix.${k}`);
  };
  const mix = { terra: w('terra'), 'claude-acp': w('claude-acp') };
  if (mix.terra + mix['claude-acp'] <= 0) bad('review_mix (all zero)');
  if (v.sticky !== 'pr') bad('sticky');
  const rv = isObj(v.reviewers) ? v.reviewers : bad('reviewers');
  const reviewers = {} as Record<Reviewer, { engine: string; acpBackend?: string }>;
  for (const r of ['terra', 'claude-acp', 'grok'] as const) {
    const row = isObj(rv[r]) ? rv[r] as Obj : bad(`reviewers.${r}`);
    const engine = typeof row.engine === 'string' && row.engine.trim() ? row.engine.trim() : bad(`reviewers.${r}.engine`);
    const acpBackend = row.acp_backend === undefined ? undefined : typeof row.acp_backend === 'string' && row.acp_backend.trim() ? row.acp_backend.trim() : bad(`reviewers.${r}.acp_backend`);
    if (forbidden(engine) || (acpBackend && forbidden(acpBackend))) bad(`reviewers.${r} (forbidden engine)`);
    reviewers[r] = { engine, ...(acpBackend ? { acpBackend } : {}) };
  }
  for (const k of Object.keys(rv)) if (!(k in reviewers)) bad(`reviewers.${k} (unknown reviewer)`);
  const blocked = isObj(v.blocked) ? v.blocked : bad('blocked');
  const tb = isObj(blocked.terra) ? blocked.terra : bad('blocked.terra');
  const lvl = tb.codex_level_at_or_above;
  if (!(LEVELS as readonly unknown[]).includes(lvl)) bad('blocked.terra.codex_level_at_or_above');
  const cp = isObj(v.claude_pool) ? v.claude_pool : bad('claude_pool');
  if (cp.order !== 'reset-nearest') bad('claude_pool.order');
  const age = cp.probe_max_age_min;
  if (typeof age !== 'number' || !Number.isFinite(age) || age <= 0) bad('claude_pool.probe_max_age_min');
  if (typeof cp.probe_model !== 'string' || !cp.probe_model.trim() || forbidden(cp.probe_model)) bad('claude_pool.probe_model');
  const wb = v.when_both_blocked;
  if (wb !== 'grok' && wb !== null) bad('when_both_blocked');
  return {
    mix, sticky: 'pr', reviewers, terraBlockedAt: lvl as CodexLevel,
    claudePool: { order: 'reset-nearest', probeMaxAgeMin: age as number, probeModel: (cp.probe_model as string).trim() },
    whenBothBlocked: wb as 'grok' | null, forbid,
  };
}

export const reviewMixPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'review-mix.yaml');
export function loadReviewMixPolicy(path = reviewMixPolicyPath()): ReviewMixPolicy {
  return parseReviewMixPolicy(parse(readFileSync(path, 'utf8')));
}

// ── ② the slot ────────────────────────────────────────────────────────────────────────────────────────────────────

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** The PR's own reviewer by weight: weights reduced by gcd, PR number mod the reduced total, policy order terra → claude-acp.
 *  Consecutive PRs alternate exactly at 1:1; the head is never an input, so every re-review of a PR keeps its reviewer. */
export function mixSlot(pr: number, mix: Readonly<Record<MixReviewer, number>>): { reviewer: MixReviewer; slot: number; total: number } {
  if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error(`review-mix: not a PR number: ${pr}`);
  const live = MIX_REVIEWERS.filter((r) => mix[r] > 0);
  const g = live.reduce((acc, r) => gcd(acc, mix[r]), 0);
  const weights = MIX_REVIEWERS.map((r) => (mix[r] > 0 ? mix[r] / g : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  const slot = pr % total;
  let offset = 0;
  for (const [i, r] of MIX_REVIEWERS.entries()) {
    offset += weights[i]!;
    if (slot < offset) return { reviewer: r, slot, total };
  }
  /* c8 ignore next */ throw new Error('review-mix: slot out of range');
}

// ── ③ the Claude pool ─────────────────────────────────────────────────────────────────────────────────────────────

export interface ClaudeAccountState {
  readonly account: string;
  readonly home: string;
  /** The home holds a login (credentials present). false → skipped («미로그인 = 건너뜀»). */
  readonly loggedIn: boolean;
  /** The account's latest CLI rate_limit_event sample (claude-hands fuelSampleFromEvent), or null. */
  readonly sample: FuelSample | null;
  readonly resetHint: Weekday | null;
}
export interface ClaudePick {
  readonly account: string | null;
  readonly home: string | null;
  /** Each pool account in the order looked at, with the verdict. */
  readonly looked: readonly { readonly account: string; readonly resetAt: number | null; readonly resetFrom: 'sample' | 'hint' | 'none'; readonly verdict: string }[];
  /** The chosen account has no fresh sample (allowed, but the line says so). */
  readonly unmeasured: boolean;
}

const DAY = 86_400_000; // not-policy: one day in ms

/** Next occurrence of a weekday (00:00 local of `tzOffsetMin`) after now. */
export function nextWeekday(day: Weekday, now: number, tzOffsetMin = 540): number {
  const local = now + tzOffsetMin * 60_000;
  const midnight = Math.floor(local / DAY) * DAY;
  const today = new Date(midnight).getUTCDay();
  const want = WEEKDAYS.indexOf(day);
  let add = (want - today + 7) % 7;
  if (add === 0 && local >= midnight) add = 7;
  return midnight + add * DAY - tzOffsetMin * 60_000;
}

/** Pick the Claude account for a review: reset-nearest first (the seven_day share that expires soonest), skipping a home without a
 *  login, a rejected window, overage (when never_overage) and seven_day used ≥ stop_at. No fresh sample = allowed, ordered by hint. */
export function pickClaudeAccount(input: { accounts: readonly ClaudeAccountState[]; fuel: Pick<ClaudeHandsPolicy['fuel'], 'stopAt' | 'neverOverage'>; maxAgeMin: number; now: number }): ClaudePick {
  const { now, fuel } = input;
  const rows = input.accounts.map((a, i) => {
    const fresh = a.sample && now - a.sample.at <= input.maxAgeMin * 60_000 ? a.sample : null;
    const seven = a.sample?.windows.seven_day;
    const sampleReset = seven && seven.resetsAt > now ? seven.resetsAt : null;
    const resetAt = sampleReset ?? (a.resetHint ? nextWeekday(a.resetHint, now) : null);
    return { a, i, fresh, resetAt, resetFrom: (sampleReset ? 'sample' : a.resetHint ? 'hint' : 'none') as 'sample' | 'hint' | 'none' };
  }).sort((x, y) => (x.resetAt ?? Infinity) - (y.resetAt ?? Infinity) || x.i - y.i);
  const looked: { account: string; resetAt: number | null; resetFrom: 'sample' | 'hint' | 'none'; verdict: string }[] = [];
  let chosen: (typeof rows)[number] | null = null;
  for (const r of rows) {
    const s = r.a.sample;
    const live = (w?: { resetsAt: number }) => !!w && w.resetsAt > now;
    let verdict = 'ok';
    if (!r.a.loggedIn) verdict = 'not logged in — skipped';
    else if (s && fuel.neverOverage && s.overage && (live(s.windows.seven_day) || live(s.windows.five_hour))) verdict = 'overage — skipped';
    else if (s && [s.windows.seven_day, s.windows.five_hour].some((w) => live(w) && w!.status === 'rejected')) verdict = 'window rejected — skipped';
    else if (s && live(s.windows.seven_day) && s.windows.seven_day!.used >= fuel.stopAt) verdict = `seven_day ${Math.round(s.windows.seven_day!.used * 100)}% ≥ ${Math.round(fuel.stopAt * 100)}% — skipped`;
    else if (!r.fresh) verdict = 'ok (no fresh sample)';
    if (!chosen && verdict.startsWith('ok')) { chosen = r; verdict = `${verdict} — chosen`; }
    else if (verdict.startsWith('ok')) verdict = `${verdict} — later reset`;
    looked.push({ account: r.a.account, resetAt: r.resetAt, resetFrom: r.resetFrom, verdict });
  }
  const pick = chosen as (typeof rows)[number] | null;
  return { account: pick?.a.account ?? null, home: pick?.a.home ?? null, looked, unmeasured: !!pick && !pick.fresh };
}

// ── ④ the decision ────────────────────────────────────────────────────────────────────────────────────────────────

export interface ReviewSignals {
  /** The highest-remaining codex account's level (= the lowest level across openai-codex accounts); null = unknown (not blocked). */
  readonly codexLevel: CodexLevel | null;
  readonly claude: ClaudePick;
  /** grok weekly usage under its cap (llm-accounts.yaml grok.weekly_cap_percent). unknown = not usable (fail closed, CEO 11-11). */
  readonly grokUsable: boolean;
}
export interface ReviewDecision {
  readonly pr: number;
  readonly primary: MixReviewer;
  readonly reviewer: Reviewer | null;
  /** Reviewers to try in order (the chosen one first, then the unblocked rest of the mix) — never GLM. */
  readonly order: readonly Reviewer[];
  readonly blocked: Readonly<Partial<Record<Reviewer, string>>>;
  readonly claudeAccount: string | null;
  /** Child env for the Claude ACP spawn (CLAUDE_CONFIG_DIR of a non-default home) — empty for the default home. */
  readonly env: Readonly<Record<string, string>>;
  readonly slot: number;
  readonly total: number;
  readonly fingerprint: string;
  readonly line: string;
}

export function reviewerFingerprint(d: { reviewer: Reviewer | null; primary: MixReviewer; pr: number; slot: number; total: number; claudeAccount: string | null }, policy: ReviewMixPolicy): string {
  const mix = MIX_REVIEWERS.map((r) => `${r}:${policy.mix[r]}`).join('/');
  return `reviewer=${d.reviewer ?? 'none'} · primary=${d.primary} · mix=${mix} · slot=${d.slot}/${d.total} · pr=${d.pr}${d.reviewer === 'claude-acp' && d.claudeAccount ? ` · account=${d.claudeAccount}` : ''}`;
}

const LEVEL_RANK: Readonly<Record<CodexLevel, number>> = { L0: 0, L1: 1, L2: 2, L3: 3 };

export function decideReviewer(input: { pr: number; policy: ReviewMixPolicy; signals: ReviewSignals; defaultHome?: string }): ReviewDecision {
  const { pr, policy, signals } = input;
  const { reviewer: primary, slot, total } = mixSlot(pr, policy.mix);
  const blocked: Partial<Record<Reviewer, string>> = {};
  if (policy.mix.terra <= 0) blocked.terra = 'weight 0';
  else if (signals.codexLevel && LEVEL_RANK[signals.codexLevel] >= LEVEL_RANK[policy.terraBlockedAt]) blocked.terra = `codex ${signals.codexLevel} ≥ ${policy.terraBlockedAt}`;
  if (policy.mix['claude-acp'] <= 0) blocked['claude-acp'] = 'weight 0';
  else if (!signals.claude.account) blocked['claude-acp'] = `no Claude account (${signals.claude.looked.map((l) => `${l.account}: ${l.verdict}`).join(' · ') || 'empty pool'})`;
  if (policy.whenBothBlocked !== 'grok') blocked.grok = 'no fallback in policy';
  else if (!signals.grokUsable) blocked.grok = 'grok usage at/over cap or unmeasured';
  const other: MixReviewer = primary === 'terra' ? 'claude-acp' : 'terra';
  const order: Reviewer[] = [primary, other].filter((r) => !blocked[r]);
  if (order.length === 0 && !blocked.grok) order.push('grok');
  const reviewer = order[0] ?? null;
  const claudeAccount = signals.claude.account;
  const env: Record<string, string> = order.includes('claude-acp') && signals.claude.home && signals.claude.home !== input.defaultHome ? { CLAUDE_CONFIG_DIR: signals.claude.home } : {};
  const base = { pr, primary, reviewer, slot, total, claudeAccount };
  const fingerprint = reviewerFingerprint(base, policy);
  const skips = Object.entries(blocked).map(([r, why]) => `${r} blocked: ${why}`);
  const line = `[review-mix] #${pr} slot ${slot}/${total} → primary ${primary} → ${reviewer ?? 'none (waiver path)'}${reviewer === 'claude-acp' ? ` (account ${claudeAccount}${signals.claude.unmeasured ? ', unmeasured' : ''})` : ''}${skips.length ? ` · ${skips.join(' · ')}` : ''}`;
  return { ...base, order, blocked, env, fingerprint, line };
}


/** The model a reviewer runs: the first resource-facts LLM route of its engine (kit/resource-facts — the one place model ids live;
 *  for an ACP reviewer it is the `--acp-model` tier). An unknown engine or a forbidden model throws. */
export function reviewerModel(reviewer: Reviewer, policy: ReviewMixPolicy, routes?: Readonly<Record<string, { engine: string; model: string }>>): string {
  const engine = policy.reviewers[reviewer].engine;
  const table = routes ?? (require('../resource-facts/index.js') as typeof import('../resource-facts/index.js')).resourceFacts().llm.routes;
  const route = Object.values(table).find((r) => r.engine === engine);
  if (!route) throw new Error(`review-mix: no resource-facts route for engine ${engine}`);
  if (policy.forbid.some((f) => route.model.toLowerCase().includes(f))) throw new Error(`review-mix: ${route.model} is a forbidden reviewer`);
  return route.model;
}
