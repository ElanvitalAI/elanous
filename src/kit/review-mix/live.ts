// Live reviewer routing. Provider-specific I/O lives in the corresponding signal modules.
import { accountHome, loadClaudeHandsPolicy, type ClaudeHandsPolicy } from '../claude-hands/index.js';
import { liveClaudeAccounts, type ClaudeSignalDeps } from './claude-fuel.js';
import { liveGeminiBlocked } from './gemini-availability.js';
import { decideReviewer, loadReviewMixPolicy, pickClaudeAccount, reviewFailureStreaks, type CodexLevel, type ReviewDecision, type ReviewMixPolicy, type ReviewSignals, type Reviewer } from './index.js';

export { claudeFuelPath, claudeProbePath, homeLoggedIn, liveClaudeAccounts, probeClaudeFuel } from './claude-fuel.js';
export { agyInstalled, geminiBlockPath, liveGeminiBlocked, recordReviewerFailure } from './gemini-availability.js';

export interface LiveSignalDeps extends ClaudeSignalDeps {
  readonly now?: number;
  readonly policy?: ReviewMixPolicy;
  readonly hands?: ClaudeHandsPolicy;
  readonly codexLevel?: () => CodexLevel | null;
  readonly grokUsable?: () => boolean;
  readonly geminiBlocked?: () => string | null;
  /** LAND-CAPACITY-AUTOSCALE ⑤: reviewers out on a failure streak · default = the review stage ledger's results. */
  readonly failing?: () => Partial<Record<Reviewer, string>>;
}

/** LAND-CAPACITY-AUTOSCALE ⑤: the review stage ledger's result rows (`stage-ledger/review.jsonl` · REVIEW-STAGE-ONE-LEDGER) → the
 *  reviewers out on a failure streak (policy blocked.failure_streak) · unreadable ledger / no rule → none (fail-open: the mix as is). */
export function liveReviewFailureBlocks(stateRoot: string, policy: ReviewMixPolicy = loadReviewMixPolicy(), now = Date.now()): Partial<Record<Reviewer, string>> {
  if (!policy.failureStreak) return {};
  try {
    const { fileReviewLedgerStore } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
    const read = fileReviewLedgerStore(stateRoot).read();
    if (!read.ok) return {};
    const results = read.rows.flatMap((r) => {
      const row = r as unknown as { phase?: string; at?: string; reason?: unknown; meta?: { reviewer?: unknown; failed?: unknown; overload?: unknown; refused?: unknown; failureReason?: unknown } };
      if (row.phase !== 'result' || typeof row.meta?.reviewer !== 'string') return [];
      const at = Date.parse(row.at ?? '');
      // REVIEW-REFUSAL-NOT-REVIEWER: `refused` rows ⊕ rows written before it whose reason already names a refusal class
      // REVIEW-DELTA-FAIL-BLAMES-REVIEWER: policy nonReviewerReasons (e.g. delta-assessment-incomplete/invalid) never blame the reviewer
      const metaReason = typeof row.meta.failureReason === 'string' && row.meta.failureReason.trim() !== '' ? row.meta.failureReason : '';
      const rowReason = typeof row.reason === 'string' && row.reason.trim() !== '' ? row.reason : '';
      const reason = metaReason || rowReason;
      const nonReviewer = reason !== '' && matchesNonReviewerReason(reason, policy.nonReviewerReasons);
      const refused = typeof row.meta.refused === 'string' || (reason !== '' && REFUSAL_REASON_RE.test(reason)) || nonReviewer;
      return Number.isFinite(at) ? [{ reviewer: row.meta.reviewer, at, failed: row.meta.failed === true, overload: row.meta.overload === true, refused, reason }] : [];
    });
    return reviewFailureStreaks(results, policy.failureStreak, now);
  } catch { return {}; }
}

/** REVIEW-DELTA-FAIL-BLAMES-REVIEWER ①: the PR-side half of the rule — a non-reviewer failure (policy non_reviewer_reasons) never
 *  blames the reviewer, so the PR itself carries the bound: rows = the review ledger's result rows · the same PR ⊕ head failed for
 *  a non-reviewer reason `pr_head_retry_max` times → spent (the reason line) · fewer / no rule → null · head `*` = any head of
 *  the PR (an upper bound: the cheap pre-check before the head is read). Pure (sims · tests). */
export function prHeadRetrySpent(rows: ReadonlyArray<unknown>, pr: number, head: string, policy: Pick<ReviewMixPolicy, 'nonReviewerReasons' | 'prHeadRetryMax'>, extra: readonly string[] = []): string | null {
  const max = policy.prHeadRetryMax;
  if (!max || !policy.nonReviewerReasons?.length || !head) return null;
  const h = head.toLowerCase();
  // One run can be written by two writers (placement ⊕ the review loop's settle row): both carry the run's id (`runId` = slot
  // token or placement call ⊕ reviewer) → counted once. A row with no id (written before it) is its own run. Never a time
  // window: separate runs always count, however close (review r2–r4).
  const runs = new Map<string, string>();
  let anon = 0;
  for (const r of rows) {
    const row = r as { phase?: string; reason?: unknown; meta?: { pr?: unknown; head?: unknown; reviewed?: unknown; failureReason?: unknown; runId?: unknown } };
    if (row.phase !== 'result' || Number(row.meta?.pr) !== pr || typeof row.meta?.head !== 'string' || (h !== '*' && row.meta.head.toLowerCase() !== h)) continue;
    if (row.meta.reviewed === true) continue;
    const reason = typeof row.meta.failureReason === 'string' && row.meta.failureReason.trim() ? row.meta.failureReason : typeof row.reason === 'string' ? row.reason : '';
    if (!matchesNonReviewerReason(reason, policy.nonReviewerReasons)) continue;
    const id = typeof row.meta.runId === 'string' && row.meta.runId ? `${row.meta.head.toLowerCase()}|${row.meta.runId}` : `anon-${anon++}`;
    runs.set(id, reason.replace(/\s+/gu, ' ').trim());
  }
  const reasons = [...runs.values()];
  for (const reason of extra) if (matchesNonReviewerReason(reason, policy.nonReviewerReasons)) reasons.push(reason.replace(/\s+/gu, ' ').trim());
  if (reasons.length < max) return null;
  return `pr-head-retry-spent: #${pr} @${h === '*' ? 'any head' : h.slice(0, 12)} failed ${reasons.length}× for PR-side reasons (max ${max} · ${[...new Set(reasons)].slice(-3).join(' | ').slice(0, 240)}) — push a new head`;
}

/** The live reading of prHeadRetrySpent (the review stage ledger) · unreadable ledger → null (fail-open: the review runs). */
export function livePrHeadRetrySpent(stateRoot: string, pr: number, head: string, policy: ReviewMixPolicy = loadReviewMixPolicy(), extra: readonly string[] = []): string | null {
  if (!policy.prHeadRetryMax) return null;
  try {
    const { fileReviewLedgerStore } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
    const read = fileReviewLedgerStore(stateRoot).read();
    return read.ok ? prHeadRetrySpent(read.rows, pr, head, policy, extra) : null;
  } catch { return null; }
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Policy-driven non-reviewer failure reason check: case-insensitive token boundary match (no accidental substring exemptions). */
export function matchesNonReviewerReason(reason: string, nonReviewerReasons: readonly string[] | undefined): boolean {
  if (!reason || !nonReviewerReasons?.length) return false;
  return nonReviewerReasons.some((token) => {
    const trimmed = token.trim();
    if (!trimmed) return false;
    return new RegExp(`(?:^|[^a-z0-9-])${escapeRegExp(trimmed)}(?:$|[^a-z0-9-])`, 'iu').test(reason);
  });
}

/** The `self review` refusal classes (PR state, not reviewer health) as they appear in a pre-`refused` row's failureReason. */
const REFUSAL_REASON_RE = /\b(waiver-needed|delta-base-invalid|delta-diff-over-budget|main-merge-unknown|main-merge-resolution-unknown|pr-head-retry-spent)\b/u;

/** The lowest level across codex accounts (= is there any codex account with room); null = no decision available. */
export function liveCodexLevel(): CodexLevel | null {
  try {
    const { llmAccountDecision } = require('../resource-facts/llm-decide.js') as typeof import('../resource-facts/llm-decide.js');
    const rows = llmAccountDecision('review-mix').accounts.filter((a) => a.provider === 'openai-codex');
    if (!rows.length) return null;
    return rows.map((a) => a.level as CodexLevel).sort()[0] ?? null;
  } catch { return null; }
}

/** REVIEW-GROK-SIGNAL (12-07 10:1x P0 · Claude subscription limit until 12-11 → review = terra only · cap 4): the grok half read only the
 *  usage-store snapshot, which nothing on HQ writes any more — «unknown» → «grok blocked» while the brain door (the same account facts
 *  the guardian routes on · statusline llm-usage cache) said grok 7 % of its 80 % cap. Now: the usage-store verdict when it has one,
 *  else the account facts row (weekly used % against the resource-facts cap `grokWeeklyExhaustedPercent`). No row = not usable. */
export function grokUsableFromFacts(rows: ReadonlyArray<{ provider?: string; usedPercent?: number | null; status?: string }> | null | undefined, capPercent: number): boolean {
  const g = (rows ?? []).filter((r) => r.provider === 'grok' && typeof r.usedPercent === 'number' && Number.isFinite(r.usedPercent));
  if (!g.length) return false;
  return g.some((r) => (r.usedPercent as number) < capPercent && !/exhaust|reject|limit/i.test(r.status ?? ''));
}
export function liveGrokUsable(): boolean {
  try {
    const q = (require('../../oauth/codex-account-store.js') as typeof import('../../oauth/codex-account-store.js')).readCachedGrokQuota();
    if (q !== 'unknown') return q === 'usable';
  } catch { /* the account facts below */ }
  try {
    const rs = require('../../llm-route/route-store.js') as typeof import('../../llm-route/route-store.js');
    const { capOf } = require('../resource-facts/index.js') as { capOf: (k: 'grokWeeklyExhaustedPercent') => number };
    return grokUsableFromFacts(rs.readAccountFacts()?.accounts as never, capOf('grokWeeklyExhaustedPercent'));
  } catch { return false; }
}

/** REVIEW-LOOP-TICK-FAST (12-07 01:0x P0 · REVIEW-LOOP ticks 6–16 min on a loaded HQ): the signals below do not depend on the PR,
 *  but every decision (one per waiting PR per tick · the land train's per-car check) re-read them — the review ledger under its lock
 *  (failure streaks), the guardian ledger (codex level), the Claude pool (a `claude -p` probe). One reading serves every decision of
 *  the same process for SIGNALS_TTL_MS (the resource-facts cache window — the same «facts are this fresh» bound) · injected deps
 *  (sims · tests) never read the memo. */
export const SIGNALS_TTL_MS = 30_000; // 출처: #43181 the resource-facts FACTS_TTL_MS window (kit/resource-facts/facts.ts)
type Signals = { readonly policy: ReviewMixPolicy; readonly hands: ClaudeHandsPolicy; readonly signals: ReviewSignals };
let signalsMemo: { key: string; at: number; v: Signals } | null = null;
export function resetReviewSignalsMemo(): void { signalsMemo = null; }

function liveSignals(deps: LiveSignalDeps, now: number): Signals {
  const injected = deps.now !== undefined || deps.policy !== undefined || deps.hands !== undefined || deps.probe !== undefined || deps.loggedIn !== undefined
    || deps.codexLevel !== undefined || deps.grokUsable !== undefined || deps.geminiBlocked !== undefined || deps.failing !== undefined;
  const key = deps.stateRoot;
  const wall = Date.now();
  if (!injected && signalsMemo && signalsMemo.key === key && wall >= signalsMemo.at && wall - signalsMemo.at < SIGNALS_TTL_MS) return signalsMemo.v;
  const policy = deps.policy ?? loadReviewMixPolicy();
  const hands = deps.hands ?? loadClaudeHandsPolicy();
  const accounts = liveClaudeAccounts(deps, policy, hands, now);
  const claude = pickClaudeAccount({ accounts, fuel: hands.fuel, maxAgeMin: hands.fuel.sampleMaxAgeMin, now });
  const v: Signals = { policy, hands, signals: { codexLevel: (deps.codexLevel ?? liveCodexLevel)(), claude, grokUsable: (deps.grokUsable ?? liveGrokUsable)(),
    geminiBlocked: (deps.geminiBlocked ?? (() => liveGeminiBlocked(deps.stateRoot, now)))(),
    failing: (deps.failing ?? (() => liveReviewFailureBlocks(deps.stateRoot, policy, now)))() } };
  if (!injected) signalsMemo = { key, at: Date.now(), v }; // the window starts when the reading is done (a slow probe never expires it at once)
  return v;
}

/** The ONE live review decision every caller uses. */
export function liveReviewDecision(pr: number, deps: LiveSignalDeps & { readonly authorFamilies?: readonly string[] }): ReviewDecision {
  const now = deps.now ?? Date.now();
  const { policy, hands, signals } = liveSignals(deps, now);
  return decideReviewer({ pr, policy, defaultHome: accountHome('default', hands), ...(deps.authorFamilies !== undefined ? { authorFamilies: deps.authorFamilies } : {}), signals });
}
