// REVIEW-MIX-CLAUDE-ACP-HALF (대표 11-30 08:0x «리뷰도 Claude ACP 리뷰를 이제 반은 섞어서» ⊕ 08:1x «Claude 계정 풀 · 리셋 가까운 계정부터»).
// The ONE review-reviewer decision. Pure (no IO but the one policy read): graphs/policies/review-mix.yaml ⊕ the Claude account
// table of graphs/policies/claude-hands.yaml. Live signals are read by ./live.ts; sims and tests pass their own.
//
//   ① parseReviewMixPolicy / loadReviewMixPolicy — weights · sticky key · reviewer flags · block rule · fallback · forbid (GLM refused)
//   ② mixSlot                                    — PR number → its reviewer by weight (gcd-reduced · same PR = same reviewer)
//   ③ pickClaudeAccount                          — the Claude pool: reset-nearest first · skip unlogged / rejected / overage / ≥ stop_at
//   ④ decideReviewer                             — primary by slot → the other weighted reviewers → `when_blocked` in order → none
//   ⑤ reviewerFingerprint                        — `reviewer=<r> · mix=… · slot=… · pr=…` carried by every saved result
//
// 세 얼굴: 관측 = Decision.line (one line, every skip with its reason) ⊕ fingerprint in the saved result · 판단 근거 = the YAML ⊕
//          codex level ⊕ Claude samples ⊕ grok usage · 수복과 인계 = blocked → other half → grok → none (waiver path) · never GLM.
import { join, resolve } from 'node:path';
import { llmPackView, readPolicyDoc } from '../resource-facts/llm-pack.js';
import { WEEKDAYS, type ClaudeHandsPolicy, type FuelSample, type Weekday } from '../claude-hands/index.js';
import { accountPace, adaptiveReviewMix, parseAdaptive, reviewSupplyFrom, type AdaptiveConfig, type AdaptiveMix, type PaceFact, type ReviewerSupplyRow } from './supply.js';

// REVIEW-MIX-GROK-WHEN-BOTH-BLOCKED (0.4.13 P0 · 대표 11-30 «Terra 50 : Claude ACP 50 · 한쪽 한도면 다른 쪽 · 둘 다 막히면 grok»): when
// Claude ACP and agy are both out for hours, grok is terra's regular pair — a weighted reviewer (PR-number slot · sticky), not only the
// last fallback. Its weight is optional in the YAML (absent = 0 · the old files and fingerprints are unchanged).
export type MixReviewer = 'terra' | 'claude-acp' | 'gemini-acp' | 'grok';
export type Reviewer = MixReviewer;
export const MIX_REVIEWERS: readonly MixReviewer[] = ['terra', 'claude-acp', 'gemini-acp', 'grok'];
export const REVIEWERS: readonly Reviewer[] = MIX_REVIEWERS;
/** The mix weights: terra · claude-acp · gemini-acp always written · grok optional (absent = 0). */
export type MixWeights = Readonly<Record<Exclude<MixReviewer, 'grok'>, number>> & { readonly grok?: number };
/** One reviewer's weight (an absent grok weight = 0). */
export const weightOf = (mix: MixWeights, r: MixReviewer): number => mix[r] ?? 0;
/** REVIEW-NATIVE-ACP-CHANNELS (대표 12-03 18:0x «리뷰는 native, ACP 두 채널로 다 공급»): how one reviewer's subscription is reached.
 *  native = our own provider call on the subscription (codex OAuth · grok CLI-session proxy) · acp = the vendor's own CLI over ACP. */
export type ReviewChannel = 'native' | 'acp';
export const REVIEW_CHANNELS: readonly ReviewChannel[] = ['native', 'acp'];
/** Reviewers with a sanctioned native subscription path. Claude: a Claude subscription is used only through Claude Code (ACP
 *  adapter) — there is no sanctioned subscription API to call natively. agy: the Antigravity CLI is the only sanctioned client. */
export const NATIVE_SANCTIONED: ReadonlySet<Reviewer> = new Set<Reviewer>(['terra', 'grok']);
export interface ReviewChannelPolicy {
  /** native-first / acp-first = that channel, then the other one of the same subscription · split = by PR number (sticky). */
  readonly order: 'native-first' | 'acp-first' | 'split';
  readonly split?: Readonly<Record<ReviewChannel, number>>;
}
const LEVELS = ['L0', 'L1', 'L2', 'L3'] as const;
export type CodexLevel = typeof LEVELS[number];

export interface ReviewMixPolicy {
  readonly mix: MixWeights;
  readonly sticky: 'pr';
  readonly stickyReassign?: { readonly prFailureRuns: number; readonly pendingExpiryMin: number; readonly prFailureCooldownMin: number };
  /** How each reviewer runs: its model = the resource-facts LLM route of `engine`; with `acpBackend` it runs over ACP
   *  (`--acp --acp-backend <id> --acp-model <model>` — an explicit model so the responder reports it). */
  readonly reviewers: Readonly<Record<Reviewer, { readonly engine: string; readonly acpBackend?: string; readonly channels: readonly ReviewChannel[] }>>;
  /** REVIEW-NATIVE-ACP-CHANNELS — which channel a two-channel reviewer tries first (absent in the YAML = native-first). */
  readonly channel: ReviewChannelPolicy;
  readonly terraBlockedAt: CodexLevel;
  /** gemini-acp: a usage-limit failure without a reset time blocks it this long (a stated reset time wins). */
  readonly geminiUsageBlockMin: number;
  readonly claudePool: { readonly order: 'reset-nearest'; readonly probeMaxAgeMin: number; readonly probeModel: string };
  /** REVIEW-MIX-GROK-WHEN-BOTH-BLOCKED: grok's own weekly cap for REVIEWS (대표 11-11 «grok 사용량 70% 이상이면 쓰지 않음») — the lower of
   *  this and the account cap (resource-facts grokWeeklyExhaustedPercent) wins · absent = the account cap only. */
  readonly grokCapPercent?: number;
  /** Every weighted reviewer blocked → these, in order (grok: CEO 11-11 · terra: CEO 12-01 «리뷰 = 전부 ACP»). */
  readonly whenBlocked: readonly Reviewer[];
  readonly forbid: readonly string[];
  /** JUD-KINGDOM-LOOP-TAKEOVER: the reviewer must not be the author's model family (absent = no rule · an old file). */
  readonly independence?: Independence;
  /** LAND-CAPACITY-AUTOSCALE ⑤: a reviewer whose last `runs` results all failed (overload aside) is out for `blockMin` after the
   *  last one — its PRs go to the other half (absent = no rule). */
  readonly failureStreak?: { readonly runs: number; readonly blockMin: number };
  /** REVIEW-DELTA-FAIL-BLAMES-REVIEWER: failureReason substrings that indicate PR/delta issues, not reviewer health. */
  readonly nonReviewerReasons?: readonly string[];
  readonly nonReviewerReasonsAfterHeal?: readonly string[];
  /** REVIEW-DELTA-FAIL-BLAMES-REVIEWER: the same PR head failing for a non-reviewer reason this many times → no more runs on it. */
  readonly prHeadRetryMax?: number;
  /** REVIEW-SUPPLY-ADAPTIVE (대표 12-17): review.yaml `adaptive` — the split is recomputed from each subscription's headroom ÷ hours to
   *  reset on every reading (kit/review-mix/supply adaptiveReviewMix); `mix` is then the allowed set ⊕ base multiplier · absent = fixed. */
  readonly adaptive?: AdaptiveConfig;
}

/** JUD-KINGDOM-LOOP-TAKEOVER (대표 12-01 07:1x): «구현 손과 다른 모델이 판정» — review-mix.yaml `independence`. */
export interface Independence {
  readonly rule: 'author-runtime-differs';
  readonly reviewerFamily: Readonly<Record<Reviewer, string>>;
  readonly authorSignals: readonly { readonly family: string; readonly in: 'branch' | 'commits'; readonly re: RegExp }[];
  readonly unknownAuthor: 'mix';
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
    if (!(MIX_REVIEWERS as readonly string[]).includes(k)) bad(`review_mix.${k} (unknown reviewer — ${MIX_REVIEWERS.join(' | ')})`);
  }
  const w = (k: MixReviewer): number => {
    const n = mixRaw[k] ?? 0;
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : bad(`review_mix.${k}`);
  };
  const grokW = w('grok');
  const mix: MixWeights = { terra: w('terra'), 'claude-acp': w('claude-acp'), 'gemini-acp': w('gemini-acp'), ...(grokW > 0 ? { grok: grokW } : {}) };
  if (MIX_REVIEWERS.every((r) => weightOf(mix, r) <= 0)) bad('review_mix (all zero)');
  if (v.sticky !== 'pr') bad('sticky');
  const stickyReassign = v.sticky_reassign === undefined ? undefined : (() => {
    const row = isObj(v.sticky_reassign) ? v.sticky_reassign : bad('sticky_reassign');
    if (row.rule !== 'available-only') bad('sticky_reassign.rule');
    const runs = row.pr_failure_runs;
    if (typeof runs !== 'number' || !Number.isSafeInteger(runs) || runs < 1) bad('sticky_reassign.pr_failure_runs');
    const duration = (key: string) => {
      const value = row[key];
      return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : bad(`sticky_reassign.${key}`);
    };
    return { prFailureRuns: runs as number, pendingExpiryMin: duration('pending_expiry_min'),
      prFailureCooldownMin: duration('pr_failure_cooldown_min') };
  })();
  const rv = isObj(v.reviewers) ? v.reviewers : bad('reviewers');
  const reviewers = {} as Record<Reviewer, { engine: string; acpBackend?: string; channels: readonly ReviewChannel[] }>;
  for (const r of REVIEWERS) {
    const row = isObj(rv[r]) ? rv[r] as Obj : bad(`reviewers.${r}`);
    const engine = typeof row.engine === 'string' && row.engine.trim() ? row.engine.trim() : bad(`reviewers.${r}.engine`);
    const acpBackend = row.acp_backend === undefined ? undefined : typeof row.acp_backend === 'string' && row.acp_backend.trim() ? row.acp_backend.trim() : bad(`reviewers.${r}.acp_backend`);
    if (forbidden(engine) || (acpBackend && forbidden(acpBackend))) bad(`reviewers.${r} (forbidden engine)`);
    // Channels: written order is kept (it is not the try order — `channel.order` is). Absent = the one channel the row implies.
    const channels = row.channels === undefined
      ? [(r === 'claude-acp' || r === 'gemini-acp') ? 'acp' : 'native'] as ReviewChannel[]
      : Array.isArray(row.channels) && row.channels.length > 0 && row.channels.every((c) => (REVIEW_CHANNELS as readonly unknown[]).includes(c))
        && new Set(row.channels).size === row.channels.length ? row.channels as ReviewChannel[] : bad(`reviewers.${r}.channels`);
    if (channels.includes('acp') && !acpBackend) bad(`reviewers.${r}.channels (acp needs acp_backend)`);
    if (channels.includes('native') && !NATIVE_SANCTIONED.has(r)) bad(`reviewers.${r}.channels (no sanctioned native path for ${r} — ACP only)`);
    reviewers[r] = { engine, ...(acpBackend ? { acpBackend } : {}), channels };
  }
  for (const k of Object.keys(rv)) if (!(k in reviewers)) bad(`reviewers.${k} (unknown reviewer)`);
  const blocked = isObj(v.blocked) ? v.blocked : bad('blocked');
  const tb = isObj(blocked.terra) ? blocked.terra : bad('blocked.terra');
  const lvl = tb.codex_level_at_or_above;
  if (!(LEVELS as readonly unknown[]).includes(lvl)) bad('blocked.terra.codex_level_at_or_above');
  const gb = isObj(blocked['gemini-acp']) ? blocked['gemini-acp'] as Obj : bad('blocked.gemini-acp');
  const gmin = gb.usage_limit_block_min;
  if (typeof gmin !== 'number' || !Number.isFinite(gmin) || gmin <= 0) bad('blocked.gemini-acp.usage_limit_block_min');
  const cp = isObj(v.claude_pool) ? v.claude_pool : bad('claude_pool');
  if (cp.order !== 'reset-nearest') bad('claude_pool.order');
  const age = cp.probe_max_age_min;
  if (typeof age !== 'number' || !Number.isFinite(age) || age <= 0) bad('claude_pool.probe_max_age_min');
  if (typeof cp.probe_model !== 'string' || !cp.probe_model.trim() || forbidden(cp.probe_model)) bad('claude_pool.probe_model');
  const independence = v.independence === undefined ? undefined : parseIndependence(v.independence, bad);
  const fsRaw = blocked.failure_streak;
  const failureStreak = fsRaw === undefined ? undefined : (() => {
    const f = isObj(fsRaw) ? fsRaw : bad('blocked.failure_streak');
    const runs = f.runs; const blockMin = f.block_min;
    if (typeof runs !== 'number' || !Number.isInteger(runs) || runs < 1) bad('blocked.failure_streak.runs');
    if (typeof blockMin !== 'number' || !Number.isFinite(blockMin) || blockMin <= 0) bad('blocked.failure_streak.block_min');
    return { runs: runs as number, blockMin: blockMin as number };
  })();
  const readReasons = (key: string): string[] | undefined => {
    const arr = blocked[key];
    if (arr === undefined) return undefined;
    if (!Array.isArray(arr) || !arr.every((x) => typeof x === 'string' && x.trim())) bad(`blocked.${key}`);
    return (arr as string[]).map((x) => x.trim());
  };
  const nonReviewerReasons = readReasons('non_reviewer_reasons');
  const nonReviewerReasonsAfterHeal = readReasons('non_reviewer_reasons_after_heal');
  const grokCapPercent = blocked.grok === undefined ? undefined : (() => {
    const g = isObj(blocked.grok) ? blocked.grok as Obj : bad('blocked.grok');
    const n = g.weekly_cap_percent;
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > 100) bad('blocked.grok.weekly_cap_percent');
    return n as number;
  })();
  const prHeadRetryMax = blocked.pr_head_retry_max === undefined ? undefined : (() => {
    const n = blocked.pr_head_retry_max;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) bad('blocked.pr_head_retry_max');
    return n as number;
  })();
  const wb = v.when_blocked;
  if (!Array.isArray(wb) || !wb.every((r) => typeof r === 'string' && (REVIEWERS as readonly string[]).includes(r)) || new Set(wb).size !== wb.length) bad('when_blocked');
  return {
    mix, sticky: 'pr', reviewers, terraBlockedAt: lvl as CodexLevel, geminiUsageBlockMin: gmin as number,
    claudePool: { order: 'reset-nearest', probeMaxAgeMin: age as number, probeModel: (cp.probe_model as string).trim() },
    whenBlocked: wb as Reviewer[], forbid, ...(independence ? { independence } : {}), ...(failureStreak ? { failureStreak } : {}),
    ...(nonReviewerReasons ? { nonReviewerReasons } : {}), ...(prHeadRetryMax !== undefined ? { prHeadRetryMax } : {}),
    ...(nonReviewerReasonsAfterHeal ? { nonReviewerReasonsAfterHeal } : {}),
    ...(grokCapPercent !== undefined ? { grokCapPercent } : {}),
    ...(stickyReassign ? { stickyReassign } : {}),
    ...(v.adaptive !== undefined ? { adaptive: parseAdaptive(v.adaptive, MIX_REVIEWERS, bad)! } : {}),
    channel: parseChannelPolicy(v.channel, bad),
  };
}

function parseChannelPolicy(raw: unknown, bad: (path: string) => never): ReviewChannelPolicy {
  if (raw === undefined) return { order: 'native-first' };
  const v = isObj(raw) ? raw : bad('channel');
  const order = v.order;
  if (order !== 'native-first' && order !== 'acp-first' && order !== 'split') bad('channel.order (native-first | acp-first | split)');
  if (order !== 'split') return { order: order as 'native-first' | 'acp-first' };
  const sp = isObj(v.split) ? v.split : bad('channel.split');
  const w = (c: ReviewChannel): number => {
    const n = sp[c] ?? 0;
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : bad(`channel.split.${c}`);
  };
  const split = { native: w('native'), acp: w('acp') };
  if (split.native + split.acp <= 0) bad('channel.split (all zero)');
  return { order: 'split', split };
}

/** REVIEW-NATIVE-ACP-CHANNELS — the channels one review tries for `reviewer`, in order. The second entry (when there is one) is
 *  the OTHER channel of the SAME subscription: a failed channel switches there, never to a paid route. Split = deterministic by
 *  PR number (same PR = same order) on a key independent of the reviewer slot (`floor(pr / mixTotal)`), so a reviewer's PRs still
 *  spread over both channels. */
export function reviewChannels(reviewer: Reviewer, pr: number, policy: Pick<ReviewMixPolicy, 'reviewers' | 'channel' | 'mix'>): ReviewChannel[] {
  const own = policy.reviewers[reviewer].channels;
  if (own.length < 2) return [...own];
  let first: ReviewChannel = 'native';
  if (policy.channel.order === 'acp-first') first = 'acp';
  else if (policy.channel.order === 'split' && policy.channel.split) {
    const { native, acp } = policy.channel.split;
    const live = MIX_REVIEWERS.filter((r) => weightOf(policy.mix, r) > 0);
    const g = live.reduce((acc, r) => gcd(acc, weightOf(policy.mix, r)), 0) || 1;
    const mixTotal = Math.max(1, live.reduce((a, r) => a + weightOf(policy.mix, r) / g, 0));
    const cg = gcd(native, acp) || 1;
    const slot = Math.floor(pr / mixTotal) % ((native + acp) / cg);
    first = slot < native / cg ? 'native' : 'acp';
  }
  return first === 'native' ? ['native', 'acp'] : ['acp', 'native'];
}

function parseIndependence(raw: unknown, bad: (path: string) => never): Independence {
  const v = isObj(raw) ? raw : bad('independence');
  if (v.rule !== 'author-runtime-differs') bad('independence.rule');
  const rf = isObj(v.reviewer_family) ? v.reviewer_family : bad('independence.reviewer_family');
  const reviewerFamily = {} as Record<Reviewer, string>;
  for (const r of REVIEWERS) {
    const f = rf[r];
    reviewerFamily[r] = typeof f === 'string' && f.trim() ? f.trim().toLowerCase() : bad(`independence.reviewer_family.${r}`);
  }
  const sig = Array.isArray(v.author_signals) && v.author_signals.length ? v.author_signals : bad('independence.author_signals');
  const authorSignals = sig.map((x, i) => {
    const row = isObj(x) ? x : bad(`independence.author_signals[${i}]`);
    const family = typeof row.family === 'string' && row.family.trim() ? row.family.trim().toLowerCase() : bad(`independence.author_signals[${i}].family`);
    if (typeof row.re !== 'string' || !row.re.trim()) bad(`independence.author_signals[${i}].re`);
    const where: 'branch' | 'commits' = row.in === 'branch' || row.in === 'commits' ? row.in : bad(`independence.author_signals[${i}].in (branch | commits)`);
    let re: RegExp;
    try { re = new RegExp(row.re as string, 'imu'); } catch { return bad(`independence.author_signals[${i}].re (not a regex)`); }
    return { family, in: where, re };
  });
  if (v.unknown_author !== 'mix') bad('independence.unknown_author');
  return { rule: 'author-runtime-differs', reviewerFamily, authorSignals, unknownAuthor: 'mix' };
}

/** Pure: the author's model families from the PR's head branch name and its commit messages (each signal reads only its own source ·
 *  the PR body is never read — it mentions reviewers) — every family whose signal matches (several = all excluded) · none = [] (unknown
 *  author → the mix as is). */
export function authorFamilies(src: { readonly branch: string; readonly commits: string }, policy: Pick<ReviewMixPolicy, 'independence'>): string[] {
  const ind = policy.independence;
  if (!ind) return [];
  return [...new Set(ind.authorSignals.filter((s) => s.re.test(s.in === 'branch' ? src.branch : src.commits)).map((s) => s.family))].sort();
}

/** The review row of the LLM routing policy pack (graphs/policies/llm/uses.yaml review · LLM-ROUTING-POLICY-PACK 12-01).
 *  review-mix.yaml is a one-release alias of it. */
export const reviewMixPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'llm', 'uses.yaml');
/** No path = the pack (kit/resource-facts/llm-pack review view) · a path = that file (an `alias_of` file = the pack). */
export function loadReviewMixPolicy(path?: string): ReviewMixPolicy {
  return parseReviewMixPolicy(path ? readPolicyDoc(path, 'review-mix') : llmPackView('review-mix'));
}

// ── ② the slot ────────────────────────────────────────────────────────────────────────────────────────────────────

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
const SPREAD_STRIDE = 104_729; // not-policy: a prime above any slot total (≤ 100) — coprime with every total, so the stride is a permutation

/** The PR's own reviewer by weight: weights reduced by gcd, PR number mod the reduced total, policy order terra → claude-acp → gemini-acp
 *  (a weight-0 reviewer has no slot).
 *  Consecutive PRs alternate exactly at 1:1; the head is never an input, so every re-review of a PR keeps its reviewer. */
export function mixSlot(pr: number, mix: MixWeights, spread = false): { reviewer: MixReviewer; slot: number; total: number } {
  if (!Number.isSafeInteger(pr) || pr <= 0) throw new Error(`review-mix: not a PR number: ${pr}`);
  const live = MIX_REVIEWERS.filter((r) => weightOf(mix, r) > 0);
  const g = live.reduce((acc, r) => gcd(acc, weightOf(mix, r)), 0);
  const weights = MIX_REVIEWERS.map((r) => (weightOf(mix, r) > 0 ? weightOf(mix, r) / g : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  // REVIEW-SUPPLY-ADAPTIVE: an adaptive split with every reviewer at 0 (no room anywhere) has no slot — the decision finds no weighted
  // reviewer and the review waits (the judge rules decide · never a silent reviewer).
  if (total === 0) return { reviewer: MIX_REVIEWERS[0]!, slot: 0, total: 0 };
  // REVIEW-SUPPLY-ADAPTIVE: an adaptive split has up to 100 slots — consecutive PRs would sit in one reviewer's block for dozens of
  // PRs; `spread` walks the slots by a prime stride (a permutation of 0..total-1 · still a pure function of the PR number).
  const slot = spread ? (pr * SPREAD_STRIDE) % total : pr % total;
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
 *  login, a rejected window, overage (when never_overage), seven_day used ≥ stop_at and five_hour used ≥ five_hour_hold. A stale
 *  sample = allowed (its live windows still bind) · NO sample at all = skipped (fail-closed).
 *  REVIEW-CLAUDE-DEFAULT-1217 (대표 12-17 01:2x «리뷰 Claude ACP 복구» · default = the Claude OP seat's own login): the review path now
 *  keeps the hands' five_hour hold too, and an account never measured (the probe saw no rate_limit_event) takes no review — the
 *  OP seat's 5-hour window is never run to «rejected» by reviews, and an unknown window is never spent blind. */
export function pickClaudeAccount(input: { accounts: readonly ClaudeAccountState[]; fuel: Pick<ClaudeHandsPolicy['fuel'], 'stopAt' | 'neverOverage'> & Partial<Pick<ClaudeHandsPolicy['fuel'], 'fiveHourHold'>>; maxAgeMin: number; now: number }): ClaudePick {
  const { now, fuel } = input;
  const rows = input.accounts.map((a, i) => {
    const fresh = a.sample && now - a.sample.at <= input.maxAgeMin * 60_000 ? a.sample : null;
    const seven = a.sample?.windows.seven_day;
    const sampleReset = seven && seven.resetsAt > now ? seven.resetsAt : null;
    const resetAt = sampleReset ?? (a.resetHint ? nextWeekday(a.resetHint, now) : null);
    // REVIEW-SUPPLY-ADAPTIVE: one rule for every multi-account subscription — the account with the most headroom per hour to its reset
    // goes first (kit/review-mix/supply accountPace · a window resetting sooner with room left = higher pace); no sample = pace 0.
    const pace = seven && seven.resetsAt > now
      ? accountPace({ account: a.account, used: seven.used, cap: input.fuel.stopAt, resetsAt: seven.resetsAt, blocked: null }, now, { minHours: 1, unknownResetHours: 168 }).pace // 출처: #47055 · 출처: review.yaml adaptive min_hours · unknown_reset_hours defaults
      : 0;
    return { a, i, fresh, resetAt, pace, resetFrom: (sampleReset ? 'sample' : a.resetHint ? 'hint' : 'none') as 'sample' | 'hint' | 'none' };
  }).sort((x, y) => y.pace - x.pace || (x.resetAt ?? Infinity) - (y.resetAt ?? Infinity) || x.i - y.i);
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
    else if (s && fuel.fiveHourHold !== undefined && live(s.windows.five_hour) && s.windows.five_hour!.used >= fuel.fiveHourHold) verdict = `five_hour ${Math.round(s.windows.five_hour!.used * 100)}% ≥ ${Math.round(fuel.fiveHourHold * 100)}% — skipped`;
    else if (!s) verdict = 'no sample — skipped (fail-closed)';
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
  /** gemini-acp (agy acp): null = usable · else why not (no agy login · a usage-limit block until its reset). */
  readonly geminiBlocked: string | null;
  /** LAND-CAPACITY-AUTOSCALE ⑤: reviewers out on a failure streak (reviewFailureStreaks) — absent = none. */
  readonly failing?: Readonly<Partial<Record<Reviewer, string>>>;
}

/** LAND-CAPACITY-AUTOSCALE ⑤ (12-02 실측: gemini-acp 1 done of 22 results since 04:00 — «failed=failed», neither a quota nor a login
 *  error, so it stayed half of the mix while the review stage waited 18 on 8 slots): per reviewer, its last `runs` results (the review
 *  stage ledger, oldest → newest) all failed and none was an overload → out until `blockMin` after the last. Then one run probes it
 *  again: a fourth failure keeps the streak and blocks it once more. Only the mix's own reviewer names count. */
export function reviewFailureStreaks(results: ReadonlyArray<{ readonly reviewer: string; readonly at: number; readonly failed: boolean; readonly overload: boolean; readonly refused?: boolean; readonly reason?: string }>,
  streak: { readonly runs: number; readonly blockMin: number } | undefined, now: number): Partial<Record<Reviewer, string>> {
  const out: Partial<Record<Reviewer, string>> = {};
  if (!streak) return out;
  for (const r of REVIEWERS) {
    // REVIEW-REFUSAL-NOT-REVIEWER: a refused PR (delta-base-invalid · waiver-needed) says nothing about the reviewer — neither a
    // failure nor a success; it never enters the streak (12-06 16:2x: terra ⊕ claude-acp out 60 min on refusals alone).
    const mine = results.filter((x) => (x.reviewer === r || (r === 'terra' && x.reviewer.startsWith('gpt-') && x.reviewer.endsWith('-terra'))) && x.refused !== true).sort((a, b) => a.at - b.at).slice(-streak.runs);
    const latest = mine.at(-1);
    if (r === 'claude-acp' && latest?.failed && /^(?:failed: )?reviewer-bin-missing\b/u.test(latest.reason ?? '')
      && now < latest.at + streak.blockMin * 60_000) {
      out[r] = 'reviewer-bin-missing';
      continue;
    }
    if (mine.length < streak.runs || !mine.every((x) => x.failed && !x.overload)) continue;
    const last = mine[mine.length - 1]!.at;
    // REVIEW-DELTA-FAIL-BLAMES-REVIEWER ②: the block names itself — «failure-streak blocked until HH:MM · last reasons …» — so a
    // placement that skips this reviewer never reads as «not signed-in» (12-12 07:15: people took a streak for a login fault).
    const until = last + streak.blockMin * 60_000;
    if (now < until) out[r] = `failure-streak blocked until ${new Date(until).toISOString().slice(11, 16)}Z · last reasons: ${streakReasons(mine)} · ${streak.runs} failed runs in a row (last ${new Date(last).toISOString()}) — out ${streak.blockMin} min`;
  }
  return out;
}
/** The streak's failure reasons, newest first, deduped and cut (an unrecorded reason reads «unrecorded»). */
function streakReasons(rows: ReadonlyArray<{ readonly reason?: string }>): string {
  const seen: string[] = [];
  for (const x of [...rows].reverse()) {
    const r = (x.reason ?? '').replace(/\s+/gu, ' ').trim().slice(0, 80) || 'unrecorded'; // 출처: display cut only (one line per reviewer · not a policy value)
    if (!seen.includes(r)) seen.push(r);
  }
  return seen.join(' | ');
}

export interface StickyReview {
  readonly reviewer: Reviewer;
  readonly subject: string;
  readonly failing: Readonly<Partial<Record<Reviewer, string>>>;
}

export interface ReviewDecision {
  readonly mix?: MixWeights;
  readonly pr: number;
  readonly primary: MixReviewer;
  readonly reviewer: Reviewer | null;
  /** Reviewers to try in order (the chosen one first, then the unblocked rest of the mix) — never GLM. */
  readonly order: readonly Reviewer[];
  /** `when_blocked` reviewers usable now but not in `order` (the weighted ones can run) — the next step after them. */
  readonly fallback: readonly Reviewer[];
  readonly blocked: Readonly<Partial<Record<Reviewer, string>>>;
  readonly claudeAccount: string | null;
  /** Child env for the Claude ACP spawn (CLAUDE_CONFIG_DIR of a non-default home) — empty for the default home. */
  readonly env: Readonly<Record<string, string>>;
  readonly slot: number;
  readonly total: number;
  readonly fingerprint: string;
  readonly line: string;
  /** REVIEW-SUPPLY-ADAPTIVE: the split's decision basis (per reviewer headroom · pace · percent · account · why) — absent = fixed mix. */
  readonly supply?: readonly ReviewerSupplyRow[];
  /** JUD-KINGDOM-LOOP-TAKEOVER: the author families the decision honoured (absent = independence not asked). */
  readonly authorFamilies?: readonly string[];
}

export function reviewerFingerprint(d: { reviewer: Reviewer | null; primary: MixReviewer; pr: number; slot: number; total: number; claudeAccount: string | null; authorFamilies?: readonly string[] | null }, policy: ReviewMixPolicy): string {
  // grok is written only when weighted (the fingerprints of the three-reviewer mixes stay byte-identical).
  const mix = MIX_REVIEWERS.filter((r) => r !== 'grok' || weightOf(policy.mix, r) > 0).map((r) => `${r}:${weightOf(policy.mix, r)}`).join('/');
  const author = d.authorFamilies === undefined || d.authorFamilies === null || !policy.independence ? '' : ` · author=${d.authorFamilies.length ? d.authorFamilies.join('+') : 'unknown'}`;
  return `reviewer=${d.reviewer ?? 'none'} · primary=${d.primary} · mix=${mix} · slot=${d.slot}/${d.total} · pr=${d.pr}${d.reviewer === 'claude-acp' && d.claudeAccount ? ` · account=${d.claudeAccount}` : ''}${author}`;
}

const LEVEL_RANK: Readonly<Record<CodexLevel, number>> = { L0: 0, L1: 1, L2: 2, L3: 3 };

/** Why each reviewer cannot run now by its own signal (codex level · Claude pool · agy · grok cap · failure streak) — the ONE reading
 *  shared by the decision and the adaptive supply (a blocked reviewer takes 0 of the split). */
export function signalBlocks(policy: Pick<ReviewMixPolicy, 'terraBlockedAt'>, signals: ReviewSignals | null): Partial<Record<Reviewer, string>> {
  const why: Partial<Record<Reviewer, string>> = {};
  if (signals?.codexLevel && LEVEL_RANK[signals.codexLevel] >= LEVEL_RANK[policy.terraBlockedAt]) why.terra = `codex ${signals.codexLevel} ≥ ${policy.terraBlockedAt}`;
  if (signals && !signals.claude.account) why['claude-acp'] = `no Claude account (${signals.claude.looked.map((l) => `${l.account}: ${l.verdict}`).join(' · ') || 'empty pool'})`;
  if (signals?.geminiBlocked) why['gemini-acp'] = signals.geminiBlocked;
  if (signals && !signals.grokUsable) why.grok = 'grok usage at/over cap or unmeasured';
  for (const r of REVIEWERS) if (!why[r] && signals?.failing?.[r]) why[r] = signals.failing[r];
  return why;
}

/** REVIEW-SUPPLY-ADAPTIVE — THE one place a review policy gets its live split (the live decision · the Guardian allocation snapshot ·
 *  placement all call this): `adaptive` present → mix = adaptiveReviewMix over the supply (headroom ÷ hours to reset per account,
 *  a blocked reviewer 0) · absent → the policy as is. The Claude pool facts come from the same signals' `looked` verdicts. */
export function adaptiveReviewPolicy(input: { readonly policy: ReviewMixPolicy; readonly signals: ReviewSignals; readonly claudeAccounts: readonly ClaudeAccountState[];
  readonly stopAt: number; readonly paceRows: readonly PaceFact[] | null; readonly now: number }): { policy: ReviewMixPolicy; supply: AdaptiveMix | null } {
  const { policy, signals, now } = input;
  if (!policy.adaptive) return { policy, supply: null };
  const reviewers = MIX_REVIEWERS.filter((r) => weightOf(policy.mix, r) > 0);
  const verdict = new Map(signals.claude.looked.map((l) => [l.account, l.verdict]));
  const pool = input.claudeAccounts.map((a) => ({ account: a.account, verdict: verdict.get(a.account) ?? (a.loggedIn ? 'no verdict' : 'not logged in — skipped'),
    sevenDay: a.sample?.windows.seven_day ? { used: a.sample.windows.seven_day.used, resetsAt: a.sample.windows.seven_day.resetsAt } : null }));
  const blocked = signalBlocks(policy, signals);
  const supply = adaptiveReviewMix({ base: policy.mix, policy: policy.adaptive, now,
    supply: reviewSupplyFrom({ config: policy.adaptive, reviewers, paceRows: input.paceRows, claude: { pool, stopAt: input.stopAt }, blocked, now }) });
  return { policy: { ...policy, mix: supply.mix }, supply };
}

export function decideReviewer(input: { pr: number; policy: ReviewMixPolicy; signals: ReviewSignals | null; defaultHome?: string;
  /** JUD-KINGDOM-LOOP-TAKEOVER: the author's model families (authorFamilies) — a reviewer of the same family is out (independence) ·
   *  undefined = not asked (callers that review their own PR on purpose) · [] = asked, unknown author (the mix as is). */
  authorFamilies?: readonly string[]; stickyReview?: StickyReview }): ReviewDecision {
  const { pr, policy, signals } = input;
  const { reviewer: slotReviewer, slot, total } = mixSlot(pr, policy.mix, !!policy.adaptive);
  const pin = input.stickyReview?.reviewer;
  const primary = pin ?? slotReviewer;
  // Placement passes null and resolves supply per execution host through the brain door.
  // Why each reviewer cannot run now (its own signal) — independent of its weight.
  const why: Partial<Record<Reviewer, string>> = signalBlocks(policy, signals);
  // Independence (review-mix.yaml `independence`): the author's own model family never judges its PR — counts as blocked.
  const ind = policy.independence;
  if (ind && input.authorFamilies?.length) for (const r of REVIEWERS) {
    const fam = ind.reviewerFamily[r];
    if (!why[r] && input.authorFamilies.includes(fam)) why[r] = `independence: author ${fam}`;
  }
  for (const r of REVIEWERS) why[r] ??= input.stickyReview?.failing[r];
  // The weighted reviewers (primary first, then the rest in policy order); `when_blocked` only when none of them can run.
  const weighted: MixReviewer[] = [...new Set([primary, slotReviewer, ...MIX_REVIEWERS])].filter(r => weightOf(policy.mix, r) > 0);
  const order: Reviewer[] = weighted.filter((r) => !why[r]);
  if (order.length === 0) order.push(...policy.whenBlocked.filter((r) => !why[r]));
  // Usable fallbacks not already in the order (a later caller — overload, a failed run — may still move to them).
  const fallback: Reviewer[] = policy.whenBlocked.filter((r) => !why[r] && !order.includes(r));
  // The blocked map: every reviewer out by its own signal, a weight-0 reviewer that is not a fallback, grok when not a fallback.
  const blocked: Partial<Record<Reviewer, string>> = {};
  for (const r of REVIEWERS) {
    if (order.includes(r)) continue;
    if (why[r]) blocked[r] = why[r];
    else if (policy.whenBlocked.includes(r)) continue;
    else if (r === 'grok') blocked.grok = 'no fallback in policy';
    else if (weightOf(policy.mix, r) <= 0) blocked[r] = 'weight 0';
  }
  const reviewer = order[0] ?? null;
  const claudeAccount = signals?.claude.account ?? null;
  const env: Record<string, string> = order.includes('claude-acp') && signals?.claude.home && signals.claude.home !== input.defaultHome ? { CLAUDE_CONFIG_DIR: signals.claude.home } : {};
  const base = { pr, primary, reviewer, slot, total, claudeAccount, mix: policy.mix, ...(input.authorFamilies !== undefined ? { authorFamilies: [...input.authorFamilies] } : {}) };
  const fingerprint = reviewerFingerprint(base, policy);
  const skips = Object.entries(blocked).map(([r, why]) => `${r} blocked: ${why}`);
  const reassigned = pin && reviewer && reviewer !== pin
    ? ` · reviewer-reassigned: ${pin}→${reviewer} · ${weightOf(policy.mix, pin) === 0 ? 'weight 0' : why[pin]}` : '';
  const line = `[review-mix] #${pr} slot ${slot}/${total} → primary ${primary} → ${reviewer ?? 'none (waiver path)'}${reviewer === 'claude-acp' ? ` (account ${claudeAccount}${signals?.claude.unmeasured ? ', unmeasured' : ''})` : ''}${skips.length ? ` · ${skips.join(' · ')}` : ''}${reassigned}`;
  return { ...base, order, fallback, blocked, env, fingerprint, line };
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
